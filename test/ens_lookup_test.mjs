// @format
import test from "ava";
import {
  decodeAbiParameters,
  decodeFunctionResult,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionData,
  parseAbi,
  parseAbiParameters,
} from "viem";

const RPC = "http://rpc.test/";
const GATEWAY = "http://gateway.test/";
process.env.RPC_HTTP_HOST = RPC;
const { toAddress, primaryName } = await import("../src/ens.mjs");

const NAME = "kiwi.eth";
const ADDRESS = "0x2222222222222222222222222222222222222222";
const CALLBACK = "0x12345678";
const NOT_FOUND = { message: "Couldn't convert to address" };
const abi = parseAbi([
  "struct Query { address sender; string[] urls; bytes data; }",
  "function query(Query[] queries) view returns (bool[] failures, bytes[] responses)",
  "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
  "error ResolverError(bytes errorData)",
  "error ResolverNotFound(bytes name)",
  "error ReverseAddressMismatch(string primary, bytes primaryAddress)",
  "error UnreachableName(bytes name)",
]);
const revert = (errorName, ...args) => ({
  error: {
    code: 3,
    message: "execution reverted",
    data: encodeErrorResult({ abi, errorName, args }),
  },
});
const resolverRevert = revert(
  "ResolverError",
  encodeErrorResult({ abi, errorName: "UnreachableName", args: ["0x00"] }),
);

// NOTE: Stands in for the RPC: `answer` is what the Universal Resolver
// replies. "offchain" sends viem to the gateway, and wraps the error viem
// reports back in a ResolverError, like the contract does.
function stub(t, answer, gateway) {
  const original = globalThis.fetch;
  t.teardown(() => (globalThis.fetch = original));
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith(GATEWAY)) return gateway();
    if (answer === "down") throw new TypeError("fetch failed");

    const { id, params } = JSON.parse(options.body);
    const [{ to, data }] = params;
    const reply = (body) => Response.json({ jsonrpc: "2.0", id, ...body });
    if (answer !== "offchain") return reply(answer);
    if (!data.startsWith(CALLBACK)) {
      const query = { sender: to, urls: [GATEWAY], data: "0x" };
      const callData = encodeFunctionData({ abi, args: [[query]] });
      const urls = ["x-batch-gateway:true"];
      return reply(
        revert("OffchainLookup", to, urls, callData, CALLBACK, "0x"),
      );
    }
    const [response] = decodeAbiParameters(
      parseAbiParameters("bytes, bytes"),
      `0x${data.slice(10)}`,
    );
    const [failures, responses] = decodeFunctionResult({ abi, data: response });
    t.deepEqual(failures, [true]);
    return reply(revert("ResolverError", responses[0]));
  };
}
const offline = () => {
  throw new TypeError("fetch failed");
};
const broken = () => Response.json({ message: "x" }, { status: 500 });

test.serial("toAddress resolves a name", async (t) => {
  const address = encodeAbiParameters([{ type: "address" }], [ADDRESS]);
  const result = encodeAbiParameters(parseAbiParameters("bytes, address"), [
    address,
    ADDRESS,
  ]);
  stub(t, { result });
  t.is(await toAddress(NAME), ADDRESS);
});

test.serial("toAddress reports a name that doesn't exist", async (t) => {
  stub(t, revert("ResolverNotFound", "0x00"));
  await t.throwsAsync(toAddress(NAME), NOT_FOUND);
  stub(t, resolverRevert);
  await t.throwsAsync(toAddress(NAME), NOT_FOUND);
  await t.throwsAsync(toAddress("bad name.eth"), NOT_FOUND);
});

test.serial("toAddress doesn't call an outage a missing name", async (t) => {
  for (const args of [["down"], ["offchain", offline], ["offchain", broken]]) {
    stub(t, ...args);
    const err = await t.throwsAsync(toAddress(NAME));
    t.false(err.toString().includes(NOT_FOUND.message));
  }
});

test.serial("primaryName is null without a primary name", async (t) => {
  for (const answer of [
    revert("ResolverNotFound", "0x00"),
    revert("ReverseAddressMismatch", NAME, "0x"),
    resolverRevert,
  ]) {
    stub(t, answer);
    t.is(await primaryName(ADDRESS), null);
  }
});

test.serial("primaryName throws on an outage", async (t) => {
  for (const args of [["down"], ["offchain", offline], ["offchain", broken]]) {
    stub(t, ...args);
    await t.throwsAsync(primaryName(ADDRESS));
  }
});
