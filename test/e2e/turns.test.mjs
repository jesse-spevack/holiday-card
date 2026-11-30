// Families take turns in the room (turns.js), and "Who's here" lists every family (app.js).
// The party has 30 families (CROWD in harness.mjs). The turns run on the scene clock, so each test stops it.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { e2e, OUT, CROWD, GARCIA, tuckNow, said, tapRoom, until } from "./harness.mjs";

const env = await e2e();
const json = (data) => (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify(data) });
const size = (id) => (id === GARCIA.id ? GARCIA.members : CROWD.families.find((f) => f.id === id).members).length;
const people = (room) => room.reduce((n, id) => n + size(id), 0);

// A return visit with the big party, after the thank-you, on a stopped scene clock.
async function party(options = {}) {
  const opened = await env.open({ party: CROWD, mine: [GARCIA], wait: "room", ...options });
  await opened.page.waitForFunction(() => window.__hc.turns().room.length > 1);
  await tuckNow(opened.page);
  await opened.hc.pause();
  return opened;
}

// Runs one turn and moves the clock until the family that left is out of the scene.
async function turnAndWait(hc) {
  const before = await hc.turns();
  const came = await hc.nextTurn();
  const after = await hc.turns();
  const left = before.room.filter((id) => !after.room.includes(id));
  for (let i = 0; i < 40 && (await hc.turns()).leaving.length; i++) await hc.advance(0.5);
  return { came, left, before, after: await hc.turns() };
}

describe("turns in the room", { concurrency: true }, () => {
  test("the room holds 16 guest people at most, with this browser's family, and the scene matches the room", async () => {
    const { hc } = await party();
    const t = await hc.turns();
    assert.equal(t.cap, 16);
    assert.ok(t.people <= 16, `${t.people} people`);
    assert.equal(t.people, people(t.room));
    assert.ok(t.room.includes(GARCIA.id));
    assert.deepEqual((await hc.inScene()).sort(), [...t.room].sort());
    assert.equal(t.room.length + t.queue.length, 31);
    // The first turn comes 30 to 45 scene seconds after the start.
    assert.ok(t.nextIn > 0 && t.nextIn <= 45, `next turn in ${t.nextIn}`);
  });

  test("a turn: a family says Bye, walks out at the bottom, and the next one walks in", async () => {
    const { hc } = await party();
    const before = await hc.turns();
    await hc.nextTurn();
    const after = await hc.turns();
    const [left] = after.leaving;
    assert.ok(left, "a family walks out");
    assert.ok(!after.room.includes(left));
    assert.equal(after.queue.at(-1), left, "it waits at the back of the queue");
    assert.ok(after.room.includes(before.queue[0]), "the next family in the queue walks in");
    const leavers = await hc.sprites({ familyId: left });
    assert.ok(leavers.some((s) => s.bubble === "Bye!"));
    assert.ok(leavers.every((s) => s.path && s.path.y > 192), "they walk below the bottom of the room");
    await until(async () => { await hc.advance(0.5); return !(await hc.inScene()).includes(left); }, "the family is out");
    assert.ok((await hc.turns()).people <= 16);
  });

  test("the turns run on the scene clock, every 30 to 45 seconds, and cycle through every family", async () => {
    const { hc } = await party();
    const first = (await hc.turns()).room.join();
    const wait = (await hc.turns()).nextIn;
    await hc.advance(wait - 0.2);
    assert.equal((await hc.turns()).room.join(), first, "no turn before the time");
    await hc.advance(0.4);
    assert.notEqual((await hc.turns()).room.join(), first, "a turn at the time");
    const next = (await hc.turns()).nextIn;
    assert.ok(next >= 29.5 && next <= 45, `the next turn in ${next}`);

    const seen = new Set((await hc.turns()).room);
    const total = (await hc.counter()).total;
    for (let i = 0; i < 40 && seen.size < 31; i++) {
      const { after } = await turnAndWait(hc);
      after.room.forEach((id) => seen.add(id));
      assert.ok(after.room.includes(GARCIA.id), "this browser's family stays");
      assert.ok(after.people <= 16, `${after.people} people`);
      assert.ok(after.roomPets >= 1, "a pet stays in the room");
      assert.equal((await hc.counter()).total, total, "the counter keeps its total");
    }
    assert.equal(seen.size, 31, "every family got a turn");
  });

  test("a family that the guest tapped stays for 30 seconds", async () => {
    const { page, hc } = await party({ hasTouch: true });
    const t = await hc.turns();
    // The longest in that may leave: not this browser's family, and not the only pet family.
    const next = t.room.find((id) => id !== GARCIA.id && !CROWD.families.find((f) => f.id === id).members.some((m) => m.type === "dog"));
    // The family stands still in a clear spot, so the tap lands on it on a slow machine.
    await hc.stillHosts();
    await hc.stillGuests();
    await hc.place({ familyId: next }, 70, 168);
    await hc.advance(0.1);
    const at = await hc.pointOn({ familyId: next });
    await page.touchscreen.tap(at.x, at.y);
    const { left } = await turnAndWait(hc);
    assert.ok(!left.includes(next), `${next} was tapped and stays`);
    assert.ok(left.length >= 1);
  });

  test("the turns wait while an extra covers the room", async () => {
    const { page, hc } = await party({ album: true, wait: "eggs" });
    const book = await hc.bookCenter();
    await page.mouse.click(book.x, book.y);
    await page.waitForFunction(() => window.__hc.album().ready);
    assert.equal(await hc.covered(), true);
    const room = (await hc.turns()).room.join();
    await hc.turnIn(1);
    await hc.advance(5);
    assert.equal((await hc.turns()).room.join(), room, "no turn while the album is open");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !window.__hc.covered());
    await hc.advance(2);
    assert.notEqual((await hc.turns()).room.join(), room, "the turn comes after the album closes");
  });

  test("a new family from the party poll joins the front of the queue", async () => {
    let current = CROWD;
    const { hc } = await party({ routes: [["**/api/party", (r) => json(current)(r)]] });
    current = { families: [...CROWD.families, { id: "newest", name: "The Newest Family", members: [{ type: "adult", look: "t-dad" }], bubbles: [""] }] };
    await hc.pollParty();
    const t = await hc.turns();
    assert.ok(t.queue[0] === "newest" || t.room.includes("newest"), JSON.stringify(t));
    // GARCIA is not in the fake party, so it shows first. Of the party API's families, the newest shows first.
    assert.equal((await hc.whosHere()).filter((f) => f.id !== GARCIA.id)[0].id, "newest");
  });

  test("a new sign-up walks in, and other families leave to make space", async () => {
    const { page, hc } = await env.open({ party: CROWD, wait: "room", reducedMotion: "reduce" });
    await page.waitForFunction(() => window.__hc.turns().people > 12);
    await said(page, "Whose name goes on the envelope?");
    await page.getByLabel("Name on the envelope").fill("The New Family");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByLabel("Who lives at your house").fill("Ann, Bo, Cy, and Dee");
    await page.getByLabel("Who lives at your house").press("Enter");
    await page.getByLabel("Street address").fill("1428 Maple");
    await page.getByRole("button", { name: /1428 Maple Avenue/ }).click();
    await page.getByRole("button", { name: "Skip" }).click();
    // The fake API fails the first submit.
    await page.getByRole("button", { name: /Yes, send it/ }).click();
    await page.getByRole("alert").filter({ hasText: "(server)" }).waitFor();
    await page.getByRole("button", { name: /Yes, send it/ }).click();
    await said(page, "Thank you.");
    const t = await hc.turns();
    assert.ok(t.room.includes("fam12345"));
    assert.ok(t.people <= 16, `${t.people} people`);
    assert.equal((await hc.whosHere())[0].name, "The New Family");
  });
});

describe("who's here", { concurrency: true }, () => {
  test("the list shows every family, newest first, with a dot on the families in the room, and a tap brings one in", async () => {
    const { page, hc } = await party({ viewport: { width: 400, height: 860 }, reducedMotion: "reduce" });
    const button = page.getByRole("button", { name: /Who's here/ });
    assert.equal(await button.innerText(), "Who's here · 31");
    await button.click();
    await said(page, "31 families came to our party.");
    const names = await page.locator(".here-name").allInnerTexts();
    assert.deepEqual(names.slice(0, 3), ["The Garcia Family", "Family 30", "Family 29"]);
    assert.equal(names.length, 31);
    const t = await hc.turns();
    const dots = await page.locator(".here-name").evaluateAll((els) => els.map((e) => [e.dataset.id, e.querySelector(".here-dot").classList.contains("on")]));
    for (const [id, on] of dots) assert.equal(on, t.room.includes(id), id);
    await page.screenshot({ path: `${OUT}/here-400.png` });

    // Family 3 waits for a turn. A tap brings it in, the camera moves to it, and the arrow points at it.
    assert.ok(!t.room.includes("crowd03"));
    await page.locator(".here-name", { hasText: /^Family 3$/ }).click();
    await page.waitForFunction(() => window.__hc.marker().familyId === "crowd03");
    const after = await hc.turns();
    assert.ok(after.room.includes("crowd03"));
    assert.ok(after.people <= 16);
    assert.equal(after.picked.id, "crowd03");
    assert.equal(await page.locator("#app.tucked").count(), 1, "the list closes");
    assert.equal((await hc.camera()).target.zoom, 1);

    // A picked family stays for 2 minutes, through every turn.
    for (let i = 0; i < 6; i++) assert.ok((await turnAndWait(hc)).after.room.includes("crowd03"));

    // A family in the room already: only the camera and the arrow move.
    const room = (await hc.turns()).room;
    const there = room.find((id) => id !== GARCIA.id && id !== "crowd03");
    await button.click();
    await page.locator(`.here-name[data-id="${there}"]`).click();
    await page.waitForFunction((id) => window.__hc.marker().familyId === id, there);
    assert.deepEqual((await hc.turns()).room, room);
  });

  test("the list works on the form, and the form keeps what the guest typed", async () => {
    const { page } = await env.open({ party: CROWD, wait: "room" });
    await said(page, "Whose name goes on the envelope?");
    await page.getByLabel("Name on the envelope").fill("The Typed Family");
    await page.getByRole("button", { name: /Who's here/ }).click();
    await said(page, "came to our party");
    await page.getByRole("button", { name: "Done" }).click();
    await said(page, "Whose name goes on the envelope?");
    assert.equal(await page.getByLabel("Name on the envelope").inputValue(), "The Typed Family");
  });

  test("the list works in demo mode", async () => {
    const { page } = await env.open({ party: CROWD, query: "#demo", wait: "room" });
    await page.getByRole("button", { name: /Who's here · 31/ }).click();
    await said(page, "came to our party");
    assert.equal(await page.locator(".here-name").first().innerText(), "The Demo Family");
  });
});
