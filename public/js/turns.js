// Families take turns in the room, so the room never holds more than ROOM_CAP guest people.
// The hosts, this browser's own family (the one it signed up last), and a family that the guest picked from
// "Who's here" stay in. Every 30 to 45 scene seconds, one family says "Bye!", walks out at the bottom of the room,
// and the next family in the queue walks in. The queue cycles, so each family gets turns. The newest go first.
// It is a scene layer: it runs on the scene clock, so the tests can stop the clock and move it.
import { ENTRANCE, ROOM_H } from "./room.js";

// The most guest people in the room at once. The hosts do not count.
export const ROOM_CAP = 16;
export const TURNS = {
  // The scene seconds between two turns: a random time in this range.
  gap: [30, 45],
  // A family that the guest picked from "Who's here" stays this long, then it joins the turns.
  pickedSeconds: 120,
  // A family that the guest tapped this recently does not leave.
  tappedSeconds: 30,
  bye: "Bye!",
};
// Where a family that leaves walks to: below the bottom edge of the room, out of sight.
const EXIT = { x: ENTRANCE.x, y: ROOM_H + 48 };

const isPet = (m) => m.type === "dog" || m.type === "cat";
const rand = (a, b) => a + Math.random() * (b - a);

export class Turns {
  // enter(family, { walkIn }) puts a family's sprites in the scene and resolves when they are there (addFamily in app.js).
  // pinned() is the id of this browser's own family, or null. covered() is true while an extra covers the room.
  constructor({ scene, reducedMotion, enter, pinned, covered }) {
    Object.assign(this, { scene, reducedMotion, enterFamily: enter, pinned, covered });
    // Every family at the party: id -> { id, name, members, bubbles }. order is the ids, newest first.
    this.party = new Map();
    this.order = [];
    // The ids in the room now, with the scene time each one came in. The longest in leaves first.
    this.room = new Map();
    // The ids that wait for a turn, the next one first.
    this.queue = [];
    // The ids that walk out now.
    this.leaving = new Set();
    this.tappedAt = new Map();
    // A family that the guest picked: { id, until } in scene seconds.
    this.picked = null;
    this.wait = null;
  }

  // The turns start when the party is in the room. The first random choice waits until now, so the page's other
  // random choices keep their order.
  start() {
    if (this.wait === null) this.wait = rand(...TURNS.gap);
  }

  // ---- the party ----
  // fromApi: the party API's families, oldest first. mine: this browser's families. On the first call, nothing walks in.
  // A new family that the poll finds goes to the front of the queue.
  async sync(fromApi, mine, { first = false } = {}) {
    const all = [...fromApi];
    for (const f of mine) if (!all.some((a) => a.id === f.id)) all.push(f);
    const fresh = [];
    for (const f of all) {
      if (!this.party.has(f.id)) fresh.push(f.id);
      this.party.set(f.id, { id: f.id, name: f.name, members: f.members || [], bubbles: f.bubbles || [] });
    }
    const ids = new Set(all.map((f) => f.id));
    for (const id of [...this.party.keys()]) if (!ids.has(id)) this.drop(id);
    // Newest first: the API gives the oldest first. Families of this browser that the API does not know (demo mode) come first.
    this.order = [...all].reverse().map((f) => f.id);
    const newest = this.order.filter((id) => fresh.includes(id) && !this.room.has(id));
    this.queue = first ? [...newest, ...this.queue] : [...newest, ...this.queue.filter((id) => !newest.includes(id))];
    await this.fill({ walkIn: !first });
  }

  // A family that is gone from the party leaves at once.
  drop(id) {
    this.party.delete(id);
    this.queue = this.queue.filter((q) => q !== id);
    if (this.room.has(id) || this.leaving.has(id)) this.scene.removeFamily(id);
    this.room.delete(id);
    this.leaving.delete(id);
  }

  // Every family, newest first: { id, name, here }. here is true for a family in the room now.
  list() {
    return this.order.filter((id) => this.party.has(id)).map((id) => ({ id, name: this.party.get(id).name, here: this.room.has(id) }));
  }

  // The families at the party, for the extras: [{ id, name, members }].
  all() {
    return [...this.party.values()];
  }

  // ---- counts ----
  size(id) {
    return this.party.get(id)?.members.length ?? this.scene.familySprites(id).length;
  }
  people() {
    let n = 0;
    for (const id of this.room.keys()) n += this.size(id);
    return n;
  }
  hasPet(id) {
    const f = this.party.get(id);
    return f ? f.members.some(isPet) : this.scene.familySprites(id).some(isPet);
  }
  partyHasPet() {
    return [...this.party.keys()].some((id) => this.hasPet(id));
  }
  roomPets(except = []) {
    return [...this.room.keys()].filter((id) => !except.includes(id) && this.hasPet(id)).length;
  }

  // The families that must stay: this browser's own, and a picked one.
  kept(id) {
    return id === this.pinned() || (this.picked && this.picked.id === id && this.scene.time < this.picked.until);
  }

  // ---- in and out ----
  // Fills the room: the kept families first, then a pet when the party has one, then the queue while it fits.
  async fill({ walkIn }) {
    const pending = [];
    for (const id of [this.pinned(), this.picked?.id]) if (id && this.party.has(id) && !this.room.has(id)) pending.push(this.come(id, { walkIn }));
    if (this.partyHasPet() && !this.roomPets()) {
      const pet = this.queue.find((id) => this.hasPet(id));
      if (pet) {
        this.makeRoom(this.size(pet), { incomingPet: true });
        pending.push(this.come(pet, { walkIn }));
      }
    }
    for (;;) {
      const free = ROOM_CAP - this.people();
      const next = this.queue.find((id) => this.size(id) <= free);
      if (!next) break;
      pending.push(this.come(next, { walkIn }));
    }
    await Promise.all(pending);
  }

  // A family walks in, or is just there without walkIn.
  async come(id, { walkIn = true } = {}) {
    if (this.leaving.has(id)) {
      this.scene.removeFamily(id);
      this.leaving.delete(id);
    }
    this.queue = this.queue.filter((q) => q !== id);
    this.room.set(id, this.scene.time);
    await this.enterFamily(this.party.get(id), { walkIn });
    // The family left while its images loaded.
    if (!this.room.has(id) && !this.leaving.has(id)) this.scene.removeFamily(id);
  }

  // A family says goodbye and walks out at the bottom. It waits at the back of the queue.
  leave(id) {
    this.room.delete(id);
    this.queue = [...this.queue.filter((q) => q !== id), id];
    const sprites = this.scene.familySprites(id);
    if (this.reducedMotion || !sprites.length) {
      this.scene.removeFamily(id);
      return;
    }
    this.leaving.add(id);
    const talker = sprites.find((s) => !isPet(s)) || sprites[0];
    this.scene.say(talker, TURNS.bye, 3);
    sprites.forEach((s, i) => {
      s.wander = false;
      this.scene.walkTo(s, EXIT.x + (i - (sprites.length - 1) / 2) * 6, EXIT.y + (i % 2) * 4);
    });
  }

  // Sends families out until `need` more people fit. The longest in goes first. A kept family, a family that the guest
  // tapped in the last 30 seconds, and the last pet family (unless the family that comes in has a pet) stay.
  // Returns false when the room cannot make the space.
  makeRoom(need, { incomingPet = false, except = null } = {}) {
    const now = this.scene.time;
    const free = () => ROOM_CAP - this.people();
    if (need <= free()) return true;
    const out = [];
    const candidates = [...this.room.entries()]
      .filter(([id]) => id !== except && !this.kept(id) && now - (this.tappedAt.get(id) ?? -Infinity) >= TURNS.tappedSeconds)
      .sort((a, b) => a[1] - b[1])
      .map(([id]) => id);
    let left = free();
    for (const id of candidates) {
      if (need <= left) break;
      if (this.partyHasPet() && !incomingPet && this.hasPet(id) && this.roomPets([...out, id]) === 0) continue;
      out.push(id);
      left += this.size(id);
    }
    if (need > left && out.length === 0) return false;
    for (const id of out) this.leave(id);
    return need <= left;
  }

  // One turn: a family leaves, and the next in the queue comes in.
  turn() {
    const next = this.queue.find((id) => this.party.has(id));
    if (!next) return false;
    const need = this.size(next);
    // A turn always sends a family out, so the room changes also when it has a little space.
    this.makeRoom(Math.max(need, ROOM_CAP - this.people() + 1), { incomingPet: this.hasPet(next) });
    if (ROOM_CAP - this.people() < need) {
      // No family can leave for this one now. It waits at the back, and the next turn tries the next family.
      this.queue = [...this.queue.filter((q) => q !== next), next];
      return false;
    }
    this.come(next);
    // A small family can leave more space than the next one needs. More families fill it.
    this.fill({ walkIn: true });
    return true;
  }

  // ---- the guest ----
  // The guest picked a family in "Who's here". It walks in now, unless it is in the room, and it stays for 2 minutes.
  // Resolves with its sprites.
  async bring(id) {
    if (!this.party.has(id)) return [];
    this.picked = { id, until: this.scene.time + TURNS.pickedSeconds };
    if (!this.room.has(id)) {
      this.makeRoom(this.size(id), { incomingPet: this.hasPet(id), except: id });
      await this.come(id);
    }
    return this.scene.familySprites(id);
  }

  tapped(id) {
    this.tappedAt.set(id, this.scene.time);
  }

  // This browser signed up a family a moment ago. Its sprites walk in already, and others leave to make room.
  signedUp(family) {
    this.party.set(family.id, { id: family.id, name: family.name, members: family.members || [], bubbles: family.bubbles || [] });
    if (!this.order.includes(family.id)) this.order.unshift(family.id);
    this.queue = this.queue.filter((q) => q !== family.id);
    this.room.set(family.id, this.scene.time);
    // need 0: send families out until the room holds ROOM_CAP people or fewer, as far as the rules allow.
    this.makeRoom(0);
  }

  // ---- the scene layer ----
  update(dt) {
    for (const id of [...this.leaving]) {
      if (this.scene.familySprites(id).every((s) => !s.path)) {
        this.scene.removeFamily(id);
        this.leaving.delete(id);
      }
    }
    if (this.picked && this.scene.time >= this.picked.until) {
      // The picked family joins the turns as if it came in now.
      if (this.room.has(this.picked.id)) this.room.set(this.picked.id, this.scene.time);
      this.picked = null;
    }
    if (this.wait === null || this.covered()) return;
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = rand(...TURNS.gap);
    this.turn();
  }

  // For the test API.
  state() {
    return {
      room: [...this.room.keys()], queue: [...this.queue], leaving: [...this.leaving], people: this.people(), cap: ROOM_CAP,
      picked: this.picked ? { ...this.picked } : null, nextIn: this.wait, partyHasPet: this.partyHasPet(), roomPets: this.roomPets(),
    };
  }
}
