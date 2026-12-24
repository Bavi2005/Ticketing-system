// Complete ticket workflow through the real app and a real Postgres database.
// It clears ticket data, so it refuses any database not named *test*.
process.env.NODE_ENV = "test";
const fs = require("fs");
const os = require("os");
const path = require("path");
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ticket-uploads-"));
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
const request = require("supertest");
const bcrypt = require("bcryptjs");
if (!/test/i.test(new URL(process.env.DATABASE_URL).pathname))
  throw new Error("Refusing to run: DATABASE_URL must point at a *test* database");
const prisma = require("../src/utils/prisma");
const app = require("../src/server");

const password = "Workflow-test-1";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const uploads = () => fs.readdirSync(process.env.UPLOAD_DIR);
const sites = {}, users = {}, tokens = {};
const as = (who, method, url) => request(app)[method](url).set("Authorization", `Bearer ${tokens[who]}`);
const patch = (who, id, body) => as(who, "patch", `/api/tickets/${id}`).send(body);
const create = (who, extra = {}) => as(who, "post", "/api/tickets").send({
  title: "Chiller fault", description: "Level 2 plant room is leaking", category: "HVAC",
  priority: "HIGH", zone: "CENTRAL", branchId: sites.a.id, ...extra });
const newTicket = async (who = "tech", extra) => {
  const res = await create(who, extra);
  expect(res.status).toBe(201);
  return res.body;
};

async function wipe() {
  await prisma.ticket.deleteMany();
  await prisma.deletionAudit.deleteMany();
  await prisma.operator.deleteMany();
  await prisma.user.deleteMany();
  await prisma.branch.deleteMany();
}
beforeAll(async () => {
  await wipe();
  for (const [key, zone] of [["a", "CENTRAL"], ["b", "CENTRAL"], ["c", "EC"]])
    sites[key] = await prisma.branch.create({ data: { code: `WF-${key}`, name: `Site ${key.toUpperCase()}`, zone } });
  const passwordHash = await bcrypt.hash(password, 4);
  const add = async (key, data) => {
    users[key] = await prisma.user.create({ data: { email: `${key.toLowerCase()}@wf.test`, name: `WF ${key}`, passwordHash, ...data } });
  };
  // managerB is the oldest account and covers the same region as site A.
  await add("managerB", { role: "BRANCH_MANAGER", branchId: sites.b.id, siteIds: [sites.b.id], regionAccess: ["CENTRAL"], zone: "CENTRAL" });
  await add("managerA", { role: "BRANCH_MANAGER", branchId: sites.a.id, siteIds: [sites.a.id], regionAccess: ["CENTRAL"], zone: "CENTRAL" });
  await add("hq", { role: "HQ_ADMIN" });
  await add("operator", { role: "OPERATOR" });
  await add("tech", { role: "STAFF", branchId: sites.a.id, siteIds: [sites.a.id], zone: "CENTRAL" });
  await add("tech2", { role: "STAFF", branchId: sites.a.id, siteIds: [sites.a.id], zone: "CENTRAL" });
  await add("outsider", { role: "STAFF", branchId: sites.c.id, siteIds: [sites.c.id], zone: "EC" });
  for (const key of Object.keys(users)) {
    const res = await request(app).post("/api/auth/login").send({ email: `${key}@wf.test`, password });
    expect(res.status).toBe(200);
    tokens[key] = res.body.token;
  }
});
beforeEach(async () => {
  await prisma.ticket.deleteMany();
  for (const f of uploads()) fs.unlinkSync(path.join(process.env.UPLOAD_DIR, f));
});
afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
  fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});

test("every ticket endpoint requires a login", async () => {
  for (const url of ["/api/tickets", "/api/tickets/metadata", "/api/tickets/assignments", "/api/tickets/dashboard"])
    expect((await request(app).get(url)).status).toBe(401);
  expect((await request(app).post("/api/tickets").send({})).status).toBe(401);
});

test("full round trip: technician → HQ → site manager → HQ → technician → resolved → closed", async () => {
  const t = await newTicket("tech", { escalationTarget: "HQ" });
  expect(t.assignee.role).toBe("HQ_ADMIN");
  expect(t.escalatedAt).toBeTruthy();
  expect((await as("hq", "get", "/api/tickets/assignments")).body.map((x) => x.id)).toEqual([t.id]);

  const back = await patch("hq", t.id, { escalateToManager: true });
  expect(back.status).toBe(200);
  expect(back.body).toMatchObject({ assigneeId: users.managerA.id, escalatedAt: null, status: "IN_PROGRESS" });
  expect(back.body.assignee.role).toBe("BRANCH_MANAGER");
  expect(back.body.resolutionDueAt).toBe(t.resolutionDueAt);
  expect((await as("hq", "get", "/api/tickets/assignments")).body).toEqual([]);
  expect((await as("managerA", "get", "/api/tickets/assignments")).body.map((x) => x.id)).toEqual([t.id]);

  const again = await patch("managerA", t.id, { escalateToHq: true });
  expect(again.body.assigneeId).toBe(users.hq.id);
  expect(again.body.escalatedAt).toBeTruthy();
  const down = await patch("hq", t.id, { assigneeId: users.tech2.id });
  expect(down.body).toMatchObject({ assigneeId: users.tech2.id, escalatedAt: null });
  expect((await patch("tech", t.id, { status: "RESOLVED" })).status).toBe(403);
  expect((await patch("tech2", t.id, { status: "RESOLVED" })).body.resolvedAt).toBeTruthy();
  expect((await patch("tech2", t.id, { status: "IN_PROGRESS" })).status).toBe(403);
  const closed = await patch("managerA", t.id, { status: "CLOSED" });
  expect(closed.body.closedAt).toBeTruthy();
});

test("escalation prefers the site's own manager and falls back to the region", async () => {
  expect((await newTicket("tech", { escalationTarget: "SITE_MANAGER" })).assigneeId).toBe(users.managerA.id);
  await prisma.user.update({ where: { id: users.managerA.id }, data: { accessEnabled: false } });
  try {
    expect((await newTicket("tech", { escalationTarget: "SITE_MANAGER" })).assigneeId).toBe(users.managerB.id);
  } finally {
    await prisma.user.update({ where: { id: users.managerA.id }, data: { accessEnabled: true } });
  }
});

test("handing back where no manager covers the site fails clearly and changes nothing", async () => {
  const t = await newTicket("outsider", { zone: "EC", branchId: sites.c.id, escalationTarget: "HQ" });
  const res = await patch("hq", t.id, { escalateToManager: true });
  expect(res.status).toBe(400);
  expect(res.body.message).toMatch(/No active site manager/);
  expect((await prisma.ticket.findUnique({ where: { id: t.id } })).assigneeId).toBe(users.hq.id);
});

test("invalid or conflicting hand-over requests are rejected", async () => {
  const t = await newTicket("tech", { escalationTarget: "HQ" });
  for (const body of [{ escalateToManager: true, escalateToHq: true }, { escalateToManager: false }, { escalateToManager: "true" }, {}])
    expect((await patch("hq", t.id, body)).status).toBe(400);
  expect((await patch("tech", t.id, { escalateToManager: true })).status).toBe(403);
  expect((await patch("outsider", t.id, { escalateToManager: true })).status).toBe(404);
});

test("creation text is kept once and later updates follow in order", async () => {
  const t = await newTicket();
  expect(t.description).toBe("Level 2 plant room is leaking");
  expect(t.comments).toEqual([]);
  for (const [who, message] of [["tech", "first"], ["managerA", "second"], ["hq", "third"]])
    expect((await as(who, "post", `/api/tickets/${t.id}/comments`).send({ message })).status).toBe(201);
  const [seen] = (await as("tech", "get", "/api/tickets")).body;
  expect(seen.comments.map((c) => c.message)).toEqual(["first", "second", "third"]);
  expect(seen.comments.every((c) => c.createdAt >= seen.createdAt)).toBe(true);
  await as("managerA", "post", `/api/tickets/${t.id}/comments`).send({ message: "private", internal: true });
  expect((await as("tech", "get", "/api/tickets")).body[0].comments).toHaveLength(3);
  expect((await as("hq", "get", "/api/tickets")).body[0].comments).toHaveLength(4);
});

test("attachments are saved with their ticket or comment, and rejected requests leave no files", async () => {
  const form = (req, fields) => Object.entries(fields).reduce((r, [k, v]) => r.field(k, v), req).attach("attachments", png, { filename: "photo.png", contentType: "image/png" });
  const fields = { title: "Leak", description: "See photo", category: "HVAC", priority: "LOW", zone: "CENTRAL", branchId: sites.a.id };
  const t = (await form(as("tech", "post", "/api/tickets"), fields)).body;
  expect(t.attachments).toHaveLength(1);
  expect(t.attachments[0]).toMatchObject({ originalName: "photo.png", uploaderId: users.tech.id });
  expect((await request(app).get(`/uploads/${t.attachments[0].filename}`)).status).toBe(200);
  const c = await form(as("tech", "post", `/api/tickets/${t.id}/comments`), { message: "Another photo" });
  expect(c.body.attachments).toHaveLength(1);
  expect(uploads()).toHaveLength(2);

  expect((await form(as("tech", "post", "/api/tickets"), { ...fields, title: "" })).status).toBe(400);
  expect((await form(as("tech", "post", `/api/tickets/${t.id}/comments`), { message: " " })).status).toBe(400);
  expect((await form(as("outsider", "post", `/api/tickets/${t.id}/comments`), { message: "Not mine" })).status).toBe(404);
  expect(uploads()).toHaveLength(2);
  const failure = jest.spyOn(prisma.ticketComment, "create").mockRejectedValueOnce(new Error("database down"));
  expect((await form(as("tech", "post", `/api/tickets/${t.id}/comments`), { message: "Lost" })).status).toBe(500);
  failure.mockRestore();
  expect(uploads()).toHaveLength(2);

  expect((await as("hq", "delete", `/api/tickets/${t.id}`).send({ confirmation: "DELETE TICKET" })).status).toBe(200);
  expect(uploads()).toHaveLength(0);
  expect(await prisma.attachment.count()).toBe(0);
});

test("site access: other regions cannot see, update or raise tickets for a site", async () => {
  const t = await newTicket();
  expect((await as("outsider", "get", "/api/tickets")).body).toEqual([]);
  expect((await patch("outsider", t.id, { status: "RESOLVED" })).status).toBe(404);
  expect((await create("outsider")).status).toBe(403);
  expect((await patch("tech", t.id, { assigneeId: users.tech2.id })).status).toBe(403);
  expect((await patch("tech", t.id, { priority: "LOW" })).status).toBe(403);
});

test("waiting pauses the SLA clock and resuming extends the deadline by the pause", async () => {
  const t = await newTicket();
  await patch("tech", t.id, { status: "WAITING" });
  await prisma.ticket.update({ where: { id: t.id }, data: { waitingSince: new Date(Date.now() - 3600000) } });
  const res = await patch("tech", t.id, { status: "IN_PROGRESS" });
  expect(res.body.waitingSince).toBeNull();
  const extended = new Date(res.body.resolutionDueAt) - new Date(t.resolutionDueAt);
  expect(extended).toBeGreaterThanOrEqual(3600000);
  expect(extended).toBeLessThan(3610000);
});

test("simultaneous hand-overs never both apply to the same version", async () => {
  const t = await newTicket("tech", { escalationTarget: "HQ" });
  const results = await Promise.all([
    patch("hq", t.id, { escalateToManager: true }),
    patch("hq", t.id, { assigneeId: users.tech.id }),
  ]);
  const ok = results.filter((r) => r.status === 200);
  expect(ok.length).toBeGreaterThan(0);
  for (const r of results) expect([200, 409]).toContain(r.status);
  const saved = await prisma.ticket.findUnique({ where: { id: t.id } });
  expect(ok.map((r) => r.body.assigneeId)).toContain(saved.assigneeId);
});

test("dashboard totals reconcile and deletion is restricted and archived", async () => {
  const one = await newTicket(), two = await newTicket();
  await patch("tech", one.id, { status: "RESOLVED" });
  const { body } = await as("hq", "get", "/api/tickets/dashboard");
  expect(body).toMatchObject({ total: 2, resolved: 1, unresolved: 1, within: 2, missed: 0 });
  for (const who of ["tech", "managerA"])
    expect((await as(who, "delete", `/api/tickets/${two.id}`).send({ confirmation: "DELETE TICKET" })).status).toBe(403);
  expect((await as("operator", "delete", `/api/tickets/${two.id}`).send({ confirmation: "DELETE TICKET" })).status).toBe(200);
  expect((await as("operator", "get", "/api/tickets/deletion-log")).body[0].subjectLabel).toBe(two.reference);
});

test("repeated wrong passwords are throttled per account without locking others out", async () => {
  const attempt = (email, pass) => request(app).post("/api/auth/login").send({ email, password: pass });
  for (let i = 0; i < 10; i++) expect((await attempt("tech2@wf.test", "wrong")).status).toBe(401);
  expect((await attempt("TECH2@wf.test", password)).status).toBe(429);
  expect((await attempt("tech@wf.test", password)).status).toBe(200);
});
