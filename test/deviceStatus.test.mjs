// The device status record, run from the built main.js against the stand-ins in harness.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { afterFetch, app, built, server } from "./harness.mjs";

const S = 1000;

/** A configured, ready LiveSync with live sync running. */
function trashOn() {
	return { ...afterFetch(), liveSync: true,
		couchDB_URI: "https://hub.example:6984/", couchDB_DBNAME: "archive db", couchDB_USER: "sync",
		couchDB_PASSWORD: "pässword" };
}

// ------------------------------------------------------------------------------------------- the status record

const TRASH = [".trash/Private/Medical letter.md", ".trash/Private/scan.pdf", ".trash/old note.md",
	".trash/Private/Sub/deep.md"];

test("the trash is counted, never named", async () => {
	const a = app(trashOn(), { files: [...TRASH, "Notes/kept.md"], syncStatus: "PAUSED", name: "Lorenzo's iPhone",
		trashOption: "local" });
	assert.deepEqual(await built.countTrash(a), { files: 4, notes: 3, folders: 2 });
	const rec = await built.buildRecord(a, "1.2.0", { reportStatus: true }, new Date("2026-11-24T18:00:00Z"));
	assert.equal(rec.device, "Lorenzo's iPhone");
	assert.equal(rec.platform, "ios");
	assert.equal(rec.liveSync, "1.0.51");
	assert.equal(rec.quietUi, "1.2.0");
	assert.equal(rec.trashOption, "local");
	assert.deepEqual(rec.trash, { files: 4, notes: 3, folders: 2 });
	assert.deepEqual(rec.switches, { reportStatus: true });
	assert.equal((await built.buildRecord(app(trashOn(), { trashOption: "none" }), "1.2.0", {}, new Date())).trashOption,
		"none");
	const text = JSON.stringify(rec);
	for (const word of ["Medical", "scan", "old note", "Private", "deep", "kept"]) {
		assert.ok(!text.includes(word), `the record carries "${word}"`);
	}
	assert.deepEqual((await built.countTrash(app(trashOn()))), { files: 0, notes: 0, folders: 0 });
});

test("last up to date: now when LiveSync reads up to date, otherwise the last time the server was told so", async () => {
	const storage = { "quiet-ui-up-to-date-at": "2026-11-24T18:00:00.000Z" };
	let rec = await built.buildRecord(app(trashOn(), { syncStatus: "PAUSED", storage }), "1.3.0", {}, new Date("2026-11-24T19:00:00Z"));
	assert.equal(rec.sync.state, "idle");
	assert.equal(rec.upToDateAt, "2026-11-24T19:00:00.000Z");
	rec = await built.buildRecord(app(trashOn(), { syncStatus: "ERRORED", storage }), "1.3.0", {}, new Date("2026-11-24T20:00:00Z"));
	assert.equal(rec.sync.state, "stopped");
	assert.equal(rec.upToDateAt, "2026-11-24T18:00:00.000Z");   // the record of 19:00 was built and never sent
	rec = await built.buildRecord(app(trashOn()), "1.3.0", {}, new Date());
	assert.equal(rec.upToDateAt, null);
});

test("offline it reads up to date, and that time is never told later", async () => {
	const { d, puts, is } = device("PAUSED");
	const takes = server.answer, t = Date.parse("2026-12-31T08:00:00Z");
	await d.sample(t);
	server.answer = () => { throw new Error("offline"); };
	for (let n = 30; n < 3600; n += 30) await d.sample(t + n * S);
	server.answer = takes;
	is("CONNECTED");                                          // the server is back, and what was written meanwhile goes up
	await d.sample(t + 3598 * S);
	await d.write(t + 3600 * S);
	assert.deepEqual(puts.map((r) => [r.sync.state, r.upToDateAt]), [["idle", "2026-12-31T08:00:00.000Z"],
		["busy", "2026-12-31T08:00:00.000Z"]]);
	is("PAUSED");
	await d.sample(t + 3660 * S);
	assert.equal(puts.at(-1).upToDateAt, "2026-12-31T09:01:00.000Z");
});

test("the device id is made once and kept", () => {
	const storage = {};
	const id = built.deviceId(app(trashOn(), { storage }));
	assert.match(id, /^[0-9a-f]{16}$/);
	assert.equal(built.deviceId(app(trashOn(), { storage })), id);
	assert.notEqual(built.deviceId(app(trashOn())), id);
});

test("the record goes to the device's own local document on LiveSync's server, with LiveSync's login", async () => {
	const storage = { "quiet-ui-device-id": "0123456789abcdef" };
	const a = app(trashOn(), { storage });
	server.requests = [];
	server.answer = (req) => (req.method === "GET" ? { status: 404, json: { error: "not_found" } } : { status: 201, json: {} });
	assert.deepEqual(await built.writeRecord(a, { kind: "x" }), { written: true, why: "" });
	const url = "https://hub.example:6984/archive%20db/_local/quiet-ui-device-0123456789abcdef";
	assert.deepEqual(server.requests.map((r) => [r.method, r.url]), [["GET", url], ["PUT", url]]);
	const auth = "Basic " + Buffer.from("sync:pässword", "utf8").toString("base64");
	assert.equal(server.requests[1].headers.Authorization, auth);
	assert.deepEqual(JSON.parse(server.requests[1].body), { kind: "x" });

	// An existing record is updated at its revision.
	server.requests = [];
	server.answer = (req) => (req.method === "GET" ? { status: 200, json: { _rev: "0-3" } } : { status: 201, json: {} });
	assert.equal((await built.writeRecord(a, { kind: "x" })).written, true);
	assert.deepEqual(JSON.parse(server.requests[1].body), { kind: "x", _rev: "0-3" });

	// A refusal is reported, not thrown.
	server.answer = (req) => (req.method === "GET" ? { status: 404, json: {} } : { status: 401, json: {} });
	assert.deepEqual(await built.writeRecord(a, { kind: "x" }), { written: false, why: "the server answered 401" });
	server.answer = () => { throw new Error("offline"); };
	assert.equal((await built.writeRecord(a, { kind: "x" })).written, false);
});

test("nothing is sent while LiveSync is not ready, or for a remote that is not CouchDB", async () => {
	server.requests = [];
	await built.writeRecord(app(trashOn(), { ready: false }), {});
	await built.writeRecord(app({ ...trashOn(), remoteType: "MINIO" }), {});
	await built.writeRecord(app({ ...trashOn(), suspendFileWatching: true }), {});
	assert.deepEqual(server.requests, []);
});

// ------------------------------------------------------------------------------------------- when it is written

/** A device whose sync status can be set, on a server that takes everything; `puts` are the records it wrote. */
function device(syncStatus, more = {}) {
	const a = app(trashOn(), { syncStatus, ...more }), puts = [];
	server.answer = (req) => {
		if (req.method === "GET") return { status: 404, json: {} };
		puts.push(JSON.parse(req.body));
		return { status: 201, json: {} };
	};
	const stats = a.plugins.plugins["obsidian-livesync"].core.services.replicator.replicationStatics.value;
	return { d: new built.DeviceStatus(a, "1.3.0", () => ({})), puts, is: (s) => { stats.syncStatus = s; },
		sent: (n) => { stats.lastSyncPushSeq = n; } };
}

test("a phone opened for a few seconds tells that it is up to date, once, the moment the sync is through", async () => {
	const { d, puts, is } = device("CONNECTED");
	const t = Date.parse("2026-12-31T08:00:00Z");
	await d.sample(t);
	await d.sample(t + 2 * S);
	assert.equal(puts.length, 0);
	is("PAUSED");
	await d.sample(t + 4 * S);
	assert.deepEqual(puts.map((r) => [r.sync.state, r.upToDateAt]), [["idle", "2026-12-31T08:00:04.000Z"]]);
	for (let n = 6; n < 120; n += 2) await d.sample(t + n * S);
	assert.equal(puts.length, 1);
});

test("while he writes, every sync is told, but no more than twice a minute", async () => {
	const { d, puts, is } = device("PAUSED");
	for (let n = 0; n < 60; n += 2) {
		is(n % 4 ? "CONNECTED" : "PAUSED");
		await d.sample(n * S);
	}
	assert.equal(puts.length, 2);
});

test("what is still owed is written when Obsidian goes to the background, and coming back tells it anew", async () => {
	const { d, puts, is } = device("PAUSED");
	await d.sample(0);
	is("CONNECTED");
	await d.sample(2 * S);
	is("PAUSED");
	await d.sample(4 * S);                                   // too soon after the last one
	assert.equal(puts.length, 1);
	await d.turned(true, 5 * S);
	assert.equal(puts.length, 2);
	await d.turned(true, 6 * S);                             // nothing is owed
	assert.equal(puts.length, 2);
	await d.turned(false, 3600 * S);
	await d.sample(3602 * S);
	assert.equal(puts.length, 3);
});

test("a sync too short to be seen between two looks is told all the same", async () => {
	const { d, puts, sent } = device("PAUSED");
	await d.sample(0);
	assert.equal(puts.length, 1);
	sent(7);
	await d.sample(40 * S);
	assert.equal(puts.length, 2);
	await d.sample(80 * S);                                  // nothing moved
	assert.equal(puts.length, 2);
	sent(8);
	await d.turned(true, 81 * S);                            // synced and put away before the next look
	assert.equal(puts.length, 3);
});

test("before LiveSync is ready its state counts for nothing", async () => {
	const storage = {};
	const { d, puts } = device("PAUSED", { ready: false, storage });
	await d.sample(0);
	assert.equal(puts.length, 0);
	assert.equal(storage["quiet-ui-up-to-date-at"], undefined);
	d.app.plugins.plugins["obsidian-livesync"].core.services.appLifecycle.isReady = () => true;
	await d.sample(2 * S);                                   // told at once, not 30 seconds after the first look
	assert.equal(puts.length, 1);
});

test("a record the server did not take is written again", async () => {
	const { d } = device("PAUSED");
	let tries = 0;
	server.answer = () => { tries += 1; throw new Error("offline"); };
	await d.sample(0);
	await d.sample(2 * S);
	assert.equal(tries, 1);
	await d.sample(30 * S);
	assert.equal(tries, 2);
});

// ------------------------------------------------------------------------------------------- the switches

test("the switch: on by default, off stops the report, on starts it again", async () => {
	globalThis.window = { setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2 };
	globalThis.document = { visibilityState: "visible" };
	const QuietUi = built.default;
	const only = { syncDot: false, foldProperties: false, restoreSyncMode: false };
	let p = new QuietUi(app(trashOn()), { ...only });
	await p.onload();
	assert.equal(p.settings.reportStatus, true);
	assert.equal(p.children.length, 1);
	assert.equal(p.children[0].intervals.length, 2);            // the write and the up-to-date sample
	await p.update({ reportStatus: false });
	assert.equal(p.children.length, 0);
	assert.equal(p.data.reportStatus, false);
	await p.update({ reportStatus: true });
	assert.equal(p.children.length, 1);
	p = new QuietUi(app(trashOn()), { ...only, reportStatus: false });
	await p.onload();
	assert.equal(p.children.length, 0);
});
