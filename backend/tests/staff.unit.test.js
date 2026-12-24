const express = require("express");
const request = require("supertest");
const bcrypt = require("bcryptjs");
jest.mock("../src/utils/prisma", () => ({
  user: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    createMany: jest.fn(),
    updateMany: jest.fn(),
    findUnique: jest.fn(),
    delete: jest.fn(),
    deleteMany: jest.fn(),
  },
  ticket: { updateMany: jest.fn() },
  deletionAudit: { create: jest.fn(), createMany: jest.fn(), findMany: jest.fn() },
  operator: { findUnique: jest.fn(), create: jest.fn(), findMany: jest.fn() },
  branch: { findMany: jest.fn(), findUnique: jest.fn() },
  $transaction: jest.fn(),
}));
const prisma = require("../src/utils/prisma");
const c = require("../src/controllers/staffController");
const { parseStaffCsv } = require("../src/utils/staffCsv");
const { scope } = require("../src/utils/ticketing");
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.user = {
    id: "actor",
    role: req.headers["x-role"] || "OPERATOR",
    ownedOperator: req.headers["x-role"] ? null : { id: "op1" },
    operatorId: "op1",
    branchId: "br1",
    zone: "CENTRAL",
    branch: { name: "Pahang", zone: "CENTRAL" },
  };
  next();
});
app.post("/import", c.importCsv);
app.post("/staff", c.create);
app.patch("/staff/:id", c.update);
app.delete("/staff/:id", c.remove);
app.delete("/staff", c.removeMany);
app.get("/staff", c.list);
app.get("/technicians", c.technicians);
app.post("/assign", c.assignTechnician);
app.use((e, req, res, next) =>
  res
    .status(e.status || (e.code === "P2002" ? 409 : 500))
    .json({ message: e.message }),
);
const row = "Alice,alice@example.com,A-unique-password,SU,BR1,CENTRAL";
const csv = `name,email,password,role,branch_code,zone\r\n${row}\r\n`;
beforeEach(() => {
  jest.resetAllMocks();
  prisma.branch.findMany.mockResolvedValue([
    { id: "br1", code: "BR1", name: "Pahang", zone: "CENTRAL" },
    { id: "br2", code: "BR2", name: "Sabah", zone: "EC" },
  ]);
  prisma.user.findMany.mockResolvedValue([]);
  prisma.user.createMany.mockResolvedValue({ count: 1 });
  prisma.$transaction.mockImplementation((fn) => fn(prisma));
});
test("CSV handles BOM, quoted commas, escaped quotes, newlines and CRLF", () => {
  const input =
    '\uFEFFname,email,password,role,branch_code\r\n"Alice, ""A""\nB",a@example.com,123456789012,STAFF,BR1\r\n';
  expect(parseStaffCsv(input)[0].name).toBe('Alice, "A"\nB');
});
test("malformed CSV, duplicate headers, missing columns, and oversized imports are rejected", () => {
  for (const input of [
    "name,name\nA,B",
    "name,email\nA,B",
    csv + '"unfinished',
    csv + "A,B",
    "x".repeat(512001),
    csv + `${row}\n`.repeat(500),
  ])
    expect(() => parseStaffCsv(input)).toThrow();
});
test("preview exposes no passwords and operator scope is fixed by session", async () => {
  const r = await request(app)
    .post("/import")
    .send({ csv, preview: true, operatorId: "other" });
  expect(r.status).toBe(200);
  expect(r.body.count).toBe(1);
  expect(r.body.staff[0]).toMatchObject({ operatorId: "op1", role: "STAFF" });
  expect(JSON.stringify(r.body)).not.toContain("A-unique-password");
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
test("valid import hashes passwords and adds all rows in a transaction", async () => {
  const r = await request(app).post("/import").send({ csv });
  expect(r.status).toBe(201);
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  const data = prisma.user.createMany.mock.lastCall[0].data[0];
  expect(data.password).toBeUndefined();
  expect(await bcrypt.compare("A-unique-password", data.passwordHash)).toBe(
    true,
  );
  expect(data.operatorId).toBe("op1");
});
test("invalid rows, duplicate emails and existing accounts result in zero writes", async () => {
  for (const input of [
    csv + row,
    csv.replace("SU", "UNKNOWN_ROLE"),
    csv.replace("BR1", "BOGUS"),
    csv.replace("CENTRAL", "EC"),
    csv.replace("A-unique-password", "short"),
  ]) {
    const r = await request(app).post("/import").send({ csv: input });
    expect(r.status).toBe(400);
    expect(r.body.errors.length).toBeGreaterThan(0);
  }
  prisma.user.findMany.mockResolvedValue([{ email: "alice@example.com" }]);
  expect((await request(app).post("/import").send({ csv })).status).toBe(400);
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
const account = { name: "Alice", email: "alice@example.com", password: "A-unique-password", role: "STAFF", site_code: "BR1", region: "CENTRAL" };
test.each(["HQ_ADMIN", "BRANCH_MANAGER"])("%s can manually create and bulk-import technicians with inherited ownership", async (role) => {
  prisma.user.create.mockResolvedValue({ id: "new", role: "STAFF" });
  expect((await request(app).get("/staff").set("x-role", role)).status).toBe(200);
  expect((await request(app).post("/staff").set("x-role", role).send({ ...account, operatorId: "forged" })).status).toBe(201);
  expect(prisma.user.create.mock.lastCall[0].data).toMatchObject({ role: "STAFF", operatorId: "op1" });
  expect(await bcrypt.compare(account.password, prisma.user.create.mock.lastCall[0].data.passwordHash)).toBe(true);
  const preview = await request(app).post("/import").set("x-role", role).send({ csv, preview: true });
  expect(preview.status).toBe(200);
  expect(JSON.stringify(preview.body)).not.toContain(account.password);
  expect((await request(app).post("/import").set("x-role", role).send({ csv })).status).toBe(201);
  expect(prisma.user.createMany.mock.lastCall[0].data[0]).toMatchObject({ role: "STAFF", operatorId: "op1" });
});
test("HQ can create branch managers manually and through CSV", async () => {
  prisma.user.create.mockResolvedValue({ id: "new", role: "BRANCH_MANAGER" });
  expect((await request(app).post("/staff").set("x-role", "HQ_ADMIN").send({ ...account, role: "SM" })).status).toBe(201);
  expect(prisma.user.create.mock.lastCall[0].data.role).toBe("BRANCH_MANAGER");
  expect((await request(app).post("/import").set("x-role", "HQ_ADMIN").send({ csv: csv.replace(",SU,", ",SM,") })).status).toBe(201);
  expect(prisma.user.createMany.mock.lastCall[0].data[0].role).toBe("BRANCH_MANAGER");
});
test.each([
  ["HQ_ADMIN", "HQ_ADMIN"], ["HQ_ADMIN", "HQ"], ["HQ_ADMIN", "OPERATOR"],
  ["BRANCH_MANAGER", "BRANCH_MANAGER"], ["BRANCH_MANAGER", "SM"],
  ["BRANCH_MANAGER", "HQ_ADMIN"], ["BRANCH_MANAGER", "HQ"], ["BRANCH_MANAGER", "OPERATOR"],
])("%s cannot grant %s through manual creation, preview or mixed import", async (actor, role) => {
  expect((await request(app).post("/staff").set("x-role", actor).send({ ...account, role })).status).toBeGreaterThanOrEqual(400);
  const mixed = csv + `Other,other@example.com,A-unique-password,${role},BR1,CENTRAL\r\n`;
  for (const preview of [true, false]) {
    const result = await request(app).post("/import").set("x-role", actor).send({ csv: mixed, preview });
    expect(result.status).toBe(400);
    expect(result.body.errors[0].row).toBe(3);
  }
  expect(prisma.user.create).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
test("technicians cannot administer accounts", async () => {
  expect((await request(app).get("/staff").set("x-role", "STAFF")).status).toBe(403);
  expect((await request(app).post("/staff").set("x-role", "STAFF").send(account)).status).toBe(403);
  expect((await request(app).post("/import").set("x-role", "STAFF").send({ csv })).status).toBe(403);
  expect(prisma.user.create).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
test("operator has platform-wide oversight including legacy accounts and tickets", async () => {
  await request(app).get("/staff?operatorId=other");
  expect(prisma.user.findMany.mock.lastCall[0].where).toEqual({ role: { in: ["STAFF", "BRANCH_MANAGER", "HQ_ADMIN"] } });
  expect(scope({ role: "OPERATOR", id: "actor" })).toEqual({});
});
test("out of scope edits and self promotion are rejected before writing", async () => {
  prisma.user.findFirst.mockResolvedValue(null);
  expect(
    (await request(app).patch("/staff/other").send({ role: "HQ_ADMIN" }))
      .status,
  ).toBe(404);
  expect(
    (await request(app).patch("/staff/actor").send({ role: "HQ_ADMIN" }))
      .status,
  ).toBe(403);
  expect(prisma.user.updateMany).not.toHaveBeenCalled();
});
test("operator creates HQ credentials without a branch and excludes password hashes", async () => {
  prisma.user.create.mockResolvedValue({ id: "hq2", email: "hq@example.com", role: "HQ_ADMIN" });
  const r = await request(app).post("/staff").send({ name: "HQ Lead", email: "HQ@example.com", password: "Unique-hq-password", role: "HQ", operatorId: "other" });
  expect(r.status).toBe(201);
  const args = prisma.user.create.mock.lastCall[0];
  expect(args.data).toMatchObject({ role: "HQ_ADMIN", operatorId: "op1", branchId: null, zone: null });
  expect(args.select.passwordHash).toBeUndefined();
  expect(await bcrypt.compare("Unique-hq-password", args.data.passwordHash)).toBe(true);
});
test("mixed HQ, manager and technician CSV imports are atomic", async () => {
  const mixed = csv + "HQ Lead,hq@example.com,Unique-hq-password,HQ,,\r\nManager,manager@example.com,Unique-sm-password,SM,BR2,EC\r\n";
  prisma.user.createMany.mockResolvedValue({ count: 3 });
  const preview = await request(app).post("/import").send({ csv: mixed, preview: true });
  expect(preview.status).toBe(200);
  expect(preview.body.count).toBe(3);
  expect(preview.body.staff[1]).toMatchObject({ role: "HQ_ADMIN", branchId: null, zone: null });
  expect(JSON.stringify(preview.body)).not.toContain("Unique-hq-password");
  const imported = await request(app).post("/import").send({ csv: mixed });
  expect(imported.status).toBe(201);
  expect(prisma.user.createMany.mock.lastCall[0].data.map((user) => user.role)).toEqual(["STAFF", "HQ_ADMIN", "BRANCH_MANAGER"]);
});
test("operator can change legacy HQ access and keeps existing ownership", async () => {
  prisma.user.findFirst.mockResolvedValue({ id: "hq2", name: "HQ Lead", email: "hq@example.com", role: "HQ_ADMIN", branchId: null, operatorId: null });
  prisma.user.updateMany.mockResolvedValue({ count: 1 });
  prisma.user.findUnique.mockResolvedValue({ id: "hq2", role: "BRANCH_MANAGER" });
  const r = await request(app).patch("/staff/hq2").send({ role: "SM", branch_code: "BR1", zone: "CENTRAL" });
  expect(r.status).toBe(200);
  expect(prisma.user.updateMany.mock.lastCall[0].data).toMatchObject({ role: "BRANCH_MANAGER", branchId: "br1", operatorId: null });
});
test("duplicate account race aborts import with a conflict", async () => {
  prisma.$transaction.mockRejectedValue(
    Object.assign(new Error("Email exists"), { code: "P2002" }),
  );
  expect((await request(app).post("/import").send({ csv })).status).toBe(409);
});

// Exercise the actual route guards and DB-backed auth, not only controllers.
process.env.DATABASE_URL ||= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ||= "staff-route-test-secret-32";
const jwt = require("jsonwebtoken");
const routedApp = express();
routedApp.set("trust proxy", 1);
routedApp.use(express.json());
routedApp.use("/staff", require("../src/routes/staffRoutes"));
routedApp.use(require("../src/middleware/errorHandler"));
const bearer = () =>
  `Bearer ${jwt.sign({ userId: "actor" }, process.env.JWT_SECRET)}`;
test("staff routes require login and reject technician staff administration", async () => {
  expect((await request(routedApp).get("/staff")).status).toBe(401);
  prisma.user.findUnique.mockResolvedValue({ id: "actor", role: "STAFF" });
  expect(
    (await request(routedApp).get("/staff").set("Authorization", bearer()))
      .status,
  ).toBe(403);
  expect(
    (
      await request(routedApp)
        .post("/staff/import")
        .set("Authorization", bearer())
        .send({ csv })
    ).status,
  ).toBe(403);
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
test("route guards enforce current DB roles instead of JWT role claims", async () => {
  const fake = jwt.sign({ userId: "actor", role: "OPERATOR" }, process.env.JWT_SECRET);
  for (const role of ["HQ_ADMIN", "BRANCH_MANAGER", "STAFF"]) {
    prisma.user.findUnique.mockResolvedValue({ id: "actor", role, branchId: "br1" });
    expect((await request(routedApp).post("/staff").set("Authorization", `Bearer ${fake}`).send({ ...account, role: "HQ_ADMIN" })).status).toBe(403);
    expect((await request(routedApp).post("/staff/import").set("Authorization", `Bearer ${fake}`).send({ csv: csv.replace(",SU,", ",HQ_ADMIN,") })).status).toBe(role === "STAFF" ? 403 : 400);
  }
  expect(prisma.user.create).not.toHaveBeenCalled();
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
test.each(["HQ_ADMIN", "BRANCH_MANAGER"])("actual routes allow %s staff creation and CSV import", async (role) => {
  prisma.user.findUnique.mockResolvedValue({ id: "actor", role, branchId: "br1", operatorId: "op1" });
  prisma.user.create.mockResolvedValue({ id: "new", role: "STAFF" });
  // Each actor uses a separate address so these authorization tests do not exhaust the shared import limiter.
  const isolatedApp = express();
  isolatedApp.set("trust proxy", 1);
  isolatedApp.use(express.json());
  isolatedApp.use("/staff", require("../src/routes/staffRoutes"));
  isolatedApp.use(require("../src/middleware/errorHandler"));
  const ip = role === "HQ_ADMIN" ? "192.0.2.10" : "192.0.2.11";
  expect((await request(isolatedApp).post("/staff").set("X-Forwarded-For", ip).set("Authorization", bearer()).send(account)).status).toBe(201);
  expect((await request(isolatedApp).post("/staff/import").set("X-Forwarded-For", ip).set("Authorization", bearer()).send({ csv, preview: true })).status).toBe(200);
  expect((await request(isolatedApp).post("/staff/import").set("X-Forwarded-For", ip).set("Authorization", bearer()).send({ csv })).status).toBe(201);
});

const loginApp = express();
loginApp.use(express.json());
loginApp.post("/login", require("../src/controllers/authController").login);
loginApp.use(require("../src/middleware/errorHandler"));
test("one login supports all roles and disabled accounts cannot authenticate", async () => {
  const passwordHash = await bcrypt.hash("Unique-login-password", 12);
  for (const role of ["STAFF", "BRANCH_MANAGER", "HQ_ADMIN", "OPERATOR"]) {
    prisma.user.findUnique.mockResolvedValue({ id: "actor", role, passwordHash });
    const result = await request(loginApp).post("/login").send({ email: "a@test.com", password: "Unique-login-password" });
    expect(result.status).toBe(200); expect(result.body.user.role).toBe(role);
    expect(result.body.user.passwordHash).toBeUndefined();
  }
  prisma.user.findUnique.mockResolvedValue({ id: "actor", role: "STAFF", accessEnabled: false, passwordHash });
  expect((await request(loginApp).post("/login").send({ email: "a@test.com", password: "Unique-login-password" })).status).toBe(401);
  expect((await request(routedApp).get("/staff").set("Authorization", bearer())).status).toBe(401);
});
test("HQ can edit staff access but cannot grant HQ or operator privileges", async () => {
  const target = { id: "tech1", name: "Technician", email: "tech@test.com", role: "STAFF", branchId: "br1", zone: "CENTRAL", operatorId: null };
  prisma.user.findFirst.mockResolvedValue(target); prisma.user.updateMany.mockResolvedValue({ count: 1 }); prisma.user.findUnique.mockResolvedValue(target);
  expect((await request(app).patch("/staff/tech1").set("x-role", "HQ_ADMIN").send({ role: "BRANCH_MANAGER", site_code: "BR2", region: "EC", accessEnabled: false })).status).toBe(200);
  expect(prisma.user.updateMany.mock.lastCall[0].data).toMatchObject({ role: "BRANCH_MANAGER", branchId: "br2", accessEnabled: false });
  for (const role of ["HQ_ADMIN", "OPERATOR"]) expect((await request(app).patch("/staff/tech1").set("x-role", "HQ_ADMIN").send({ role })).status).toBeGreaterThanOrEqual(400);
  expect(prisma.user.findFirst.mock.lastCall[0].where.role.in).toEqual(["STAFF", "BRANCH_MANAGER"]);
});
test("site managers can move their technicians but cannot promote or reset passwords", async () => {
  const target = { id: "tech1", name: "Technician", email: "tech@test.com", role: "STAFF", branchId: "br1", zone: "CENTRAL", operatorId: null };
  prisma.user.findFirst.mockResolvedValue(target); prisma.user.updateMany.mockResolvedValue({ count: 1 }); prisma.user.findUnique.mockResolvedValue(target);
  expect((await request(app).patch("/staff/tech1").set("x-role", "BRANCH_MANAGER").send({ accessEnabled: false })).status).toBe(200);
  expect(prisma.user.findFirst.mock.lastCall[0].where).toMatchObject({ role: "STAFF", OR: expect.any(Array) });
  expect(prisma.user.updateMany.mock.lastCall[0].where).toMatchObject({ role: "STAFF", OR: expect.any(Array) });
  for (const payload of [{ role: "BRANCH_MANAGER" }, { password: "Changed-password-123" }]) expect((await request(app).patch("/staff/tech1").set("x-role", "BRANCH_MANAGER").send(payload)).status).toBe(403);
  expect((await request(app).patch("/staff/tech1").set("x-role", "BRANCH_MANAGER").send({ site_code: "BR2", region: "EC" })).status).toBe(200);
  expect(prisma.user.updateMany.mock.lastCall[0].data).toMatchObject({ branchId: "br2", zone: "EC" });
  prisma.user.findFirst.mockResolvedValue(null);
  expect((await request(app).patch("/staff/outside").set("x-role", "BRANCH_MANAGER").send({ accessEnabled: true })).status).toBe(404);
});
test("site manager sends an existing technician to any chosen site without granting extra privileges", async () => {
  prisma.branch.findMany.mockResolvedValue([{ id: "br3", zone: "SOUTHERN" }]);
  prisma.user.findFirst.mockResolvedValue({ id: "tech2", role: "STAFF", branchId: "br2" });
  prisma.user.updateMany.mockResolvedValue({ count: 1 }); prisma.user.findUnique.mockResolvedValue({ id: "tech2", role: "STAFF", branchId: "br1" });
  const result = await request(app).post("/assign").set("x-role", "BRANCH_MANAGER").send({ technicianId: "tech2", branchId: "br3", role: "HQ_ADMIN", accessEnabled: true });
  expect(result.status).toBe(200);
  expect(prisma.user.findFirst.mock.lastCall[0].where).toEqual({ id: "tech2", role: "STAFF" });
  expect(prisma.user.updateMany.mock.lastCall[0]).toEqual({ where: { id: "tech2", role: "STAFF", branchId: "br2" }, data: { branchId: "br3", zone: "SOUTHERN", siteIds: ["br3"], regionAccess: [], allSites: false } });
  expect(scope({ role: "BRANCH_MANAGER", branchId: "br1", zone: "CENTRAL" }).branch.OR).toContainEqual({ zone: { in: ["CENTRAL"] } });
  prisma.user.findFirst.mockResolvedValue(null);
  expect((await request(app).post("/assign").set("x-role", "BRANCH_MANAGER").send({ technicianId: "hq", branchId: "br3" })).status).toBe(404);
  expect((await request(app).post("/assign").set("x-role", "STAFF").send({ technicianId: "tech2" })).status).toBe(403);
});
test("site/region CSV headers work and duplicate aliases cannot bypass header validation", () => {
  expect(parseStaffCsv(csv.replace("branch_code,zone", "site_code,region"))[0]).toMatchObject({ branch_code: "BR1", zone: "CENTRAL" });
  expect(() => parseStaffCsv("name,email,password,role,site_code,branch_code\nAlice,a@test.com,Long-password-123,STAFF,BR1,BR1")).toThrow();
});
test("site-manager assignment list includes unassigned technicians and technicians at other sites", async () => {
  const response = await request(app).get("/technicians").set("x-role", "BRANCH_MANAGER");
  expect(response.status).toBe(200);
  expect(prisma.user.findMany.mock.lastCall[0].where).toEqual({ role: "STAFF" });
  expect(prisma.user.findMany.mock.lastCall[0].select.passwordHash).toBeUndefined();
});

test("managers, HQ and operator can delete accounts below them, but never protected accounts", async () => {
  expect((await request(app).delete("/staff/tech1").set("x-role", "STAFF")
    .send({ confirmation: "DELETE USER" })).status).toBe(403);
  prisma.user.findFirst.mockResolvedValue({ id: "manager2", role: "BRANCH_MANAGER" });
  expect((await request(app).delete("/staff/manager2").set("x-role", "BRANCH_MANAGER")
    .send({ confirmation: "DELETE USER" })).status).toBe(403);
  // The lookup itself is limited to technicians within the manager's sites.
  expect(prisma.user.findFirst.mock.lastCall[0].where).toMatchObject({ id: "manager2", role: "STAFF" });
  expect((await request(app).delete("/staff/actor").send({ confirmation: "DELETE USER" })).status).toBe(403);
  expect((await request(app).delete("/staff/tech1").send({})).status).toBe(400);
  prisma.user.findFirst.mockResolvedValue({ id: "other-operator", role: "OPERATOR" });
  expect((await request(app).delete("/staff/other-operator").send({ confirmation: "DELETE USER" })).status).toBe(403);
  prisma.user.findFirst.mockResolvedValue({ id: "hq2", role: "HQ_ADMIN" });
  expect((await request(app).delete("/staff/hq2").set("x-role", "HQ_ADMIN")
    .send({ confirmation: "DELETE USER" })).status).toBe(403);
  expect(prisma.user.deleteMany).not.toHaveBeenCalled();
});

test.each(["OPERATOR", "HQ_ADMIN"])("%s account deletion saves audit without a password hash", async (role) => {
  prisma.user.findFirst.mockResolvedValue({ id: "tech1", name: "Technician", email: "tech@test.com",
    role: "STAFF", passwordHash: "do-not-archive" });
  prisma.user.deleteMany.mockResolvedValue({ count: 1 });
  const result = await request(app).delete("/staff/tech1").set("x-role", role)
    .send({ confirmation: "DELETE USER" });
  expect(result.status).toBe(200);
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(prisma.ticket.updateMany).toHaveBeenCalledWith({
    where: { assigneeId: "tech1" }, data: { assigneeId: null, escalatedAt: null },
  });
  expect(prisma.user.deleteMany.mock.lastCall[0].where).toMatchObject({
    id: "tech1", role: { in: role === "HQ_ADMIN" ? ["STAFF", "BRANCH_MANAGER"] : ["STAFF", "BRANCH_MANAGER", "HQ_ADMIN"] },
  });
  const archived = prisma.deletionAudit.create.mock.lastCall[0].data;
  expect(archived).toMatchObject({ actorRole: role, subjectType: "USER", subjectId: "tech1",
    details: { id: "tech1", name: "Technician" } });
  expect(JSON.stringify(archived)).not.toContain("do-not-archive");
});

test("assignment rejects missing or unknown destination and detects a concurrent move", async () => {
  expect((await request(app).post("/assign").set("x-role", "BRANCH_MANAGER").send({ technicianId: "tech2" })).status).toBe(400);
  prisma.branch.findUnique.mockResolvedValue(null);
  expect((await request(app).post("/assign").set("x-role", "BRANCH_MANAGER").send({ technicianId: "tech2", branchId: "unknown" })).status).toBe(400);
  expect(prisma.user.updateMany).not.toHaveBeenCalled();
  prisma.branch.findUnique.mockResolvedValue({ id: "br2", zone: "EC" });
  prisma.user.findFirst.mockResolvedValue({ id: "tech2", role: "STAFF", branchId: "br1" });
  prisma.user.updateMany.mockResolvedValue({ count: 0 });
  expect((await request(app).post("/assign").set("x-role", "BRANCH_MANAGER").send({ technicianId: "tech2", branchId: "br2" })).status).toBe(409);
});
test("deletion routes reject forged operator claims on technician and manager sessions", async () => {
  // A manager stays limited to technicians in scope, so an HQ account is not found.
  for (const [role, status] of [["STAFF", 403], ["BRANCH_MANAGER", 404]]) {
    prisma.user.findUnique.mockResolvedValue({ id: `forged-${role}`, role });
    const fake = jwt.sign({ userId: "actor", role: "OPERATOR" }, process.env.JWT_SECRET);
    expect((await request(routedApp).delete("/staff/hq1").set("Authorization", `Bearer ${fake}`)
      .send({ confirmation: "DELETE USER" })).status).toBe(status);
  }
  expect(prisma.user.findFirst.mock.lastCall[0].where).toMatchObject({ id: "hq1", role: "STAFF" });
  expect(prisma.user.deleteMany).not.toHaveBeenCalled();
});

const bulkDelete = { userIds: ["tech1", "manager1"], confirmation: "DELETE USERS" };
test("operator bulk deletion deduplicates IDs and preserves history in one transaction", async () => {
  prisma.user.findMany.mockResolvedValue([{ id: "tech1", role: "STAFF" }, { id: "manager1", role: "BRANCH_MANAGER" }]);
  prisma.user.deleteMany.mockResolvedValue({ count: 2 });
  const result = await request(app).delete("/staff").send({ ...bulkDelete, userIds: [...bulkDelete.userIds, "tech1"] });
  expect(result.status).toBe(200);
  expect(result.body.count).toBe(2);
  expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  expect(prisma.ticket.updateMany).toHaveBeenCalledWith({ where: { assigneeId: { in: bulkDelete.userIds } }, data: { assigneeId: null, escalatedAt: null } });
  expect(prisma.user.deleteMany.mock.lastCall[0].where).toMatchObject({ id: { in: bulkDelete.userIds }, role: { in: ["STAFF", "BRANCH_MANAGER", "HQ_ADMIN"] } });
  expect(prisma.deletionAudit.createMany.mock.lastCall[0].data).toHaveLength(2);
});
test("bulk deletion requires a nonempty ID list and explicit confirmation", async () => {
  for (const body of [{}, { ...bulkDelete, confirmation: "DELETE USER" }, ...[[], "all", [null], [""], [12]].map(userIds => ({ ...bulkDelete, userIds }))]) {
    expect((await request(app).delete("/staff").send(body)).status).toBe(400);
  }
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
test("a protected or missing user blocks the entire batch before writes", async () => {
  expect((await request(app).delete("/staff").send({ ...bulkDelete, userIds: ["actor", "tech1"] })).status).toBe(403);
  prisma.user.findMany.mockResolvedValue([{ id: "tech1", role: "STAFF" }, { id: "manager1", role: "OPERATOR" }]);
  expect((await request(app).delete("/staff").send(bulkDelete)).status).toBe(403);
  prisma.user.findMany.mockResolvedValue([{ id: "tech1", role: "STAFF" }]);
  expect((await request(app).delete("/staff").send(bulkDelete)).status).toBe(409);
  expect(prisma.ticket.updateMany).not.toHaveBeenCalled();
  expect(prisma.user.deleteMany).not.toHaveBeenCalled();
});
test("a concurrent account change throws inside the transaction to roll back the batch", async () => {
  prisma.user.findMany.mockResolvedValue([{ id: "tech1", role: "STAFF" }, { id: "manager1", role: "BRANCH_MANAGER" }]);
  prisma.user.deleteMany.mockResolvedValue({ count: 1 });
  let transactionRejected = false;
  prisma.$transaction.mockImplementation(async fn => { try { return await fn(prisma); } catch (error) { transactionRejected = true; throw error; } });
  expect((await request(app).delete("/staff").send(bulkDelete)).status).toBe(409);
  expect(transactionRejected).toBe(true);
});
test("bulk deletion rejects missing login and forged operator claims for technicians/managers", async () => {
  expect((await request(routedApp).delete("/staff").send(bulkDelete)).status).toBe(401);
  // The manager's scope excludes manager1, so the whole batch is refused.
  prisma.user.findMany.mockResolvedValue([{ id: "tech1", role: "STAFF" }]);
  for (const [role, status] of [["STAFF", 403], ["BRANCH_MANAGER", 409]]) {
    prisma.user.findUnique.mockResolvedValue({ id: `forged-bulk-${role}`, role });
    const fake = jwt.sign({ userId: "actor", role: "OPERATOR" }, process.env.JWT_SECRET);
    expect((await request(routedApp).delete("/staff").set("X-Forwarded-For", "192.0.2.30").set("Authorization", `Bearer ${fake}`)
      .send(bulkDelete)).status).toBe(status);
  }
  expect(prisma.user.findMany.mock.lastCall[0].where).toMatchObject({ role: "STAFF" });
  expect(prisma.user.deleteMany).not.toHaveBeenCalled();
});

test("operator can delete a single selected user through the bulk route", async () => {
  prisma.user.findUnique.mockResolvedValue({ id: "actor", role: "OPERATOR" });
  prisma.user.findMany.mockResolvedValue([{ id: "tech1", role: "STAFF" }]);
  prisma.user.deleteMany.mockResolvedValue({ count: 1 });
  const isolatedApp = express(); isolatedApp.set("trust proxy", 1); isolatedApp.use(express.json());
  isolatedApp.use("/staff", require("../src/routes/staffRoutes")); isolatedApp.use(require("../src/middleware/errorHandler"));
  const response = await request(isolatedApp).delete("/staff").set("X-Forwarded-For", "192.0.2.20").set("Authorization", bearer()).send({ ...bulkDelete, userIds: ["tech1"] });
  expect(response.status).toBe(200);
  expect(response.body.count).toBe(1);
});

test.each(["P2003", "P2011"])("deletion reports actionable database upgrade guidance for %s", async (code) => {
  prisma.$transaction.mockRejectedValue(Object.assign(new Error("private database details"), { code }));
  for (const [path, payload] of [["/staff", bulkDelete], ["/staff/tech1", { confirmation: "DELETE USER" }]]) {
    const response = await request(app).delete(path).send(payload);
    expect(response.status).toBe(409);
    expect(response.body.message).toContain("20261013_user_deletion_history.sql");
    expect(response.body.message).toContain("No users were deleted");
    expect(response.body.message).not.toContain("private database details");
  }
});
test.each(["P2028", "P2034"])("deletion reports retry guidance for transaction failure %s", async (code) => {
  prisma.$transaction.mockRejectedValue(Object.assign(new Error("private database details"), { code }));
  const response = await request(app).delete("/staff").send(bulkDelete);
  expect(response.status).toBe(409);
  expect(response.body.message).toContain("Please retry");
  expect(prisma.$transaction.mock.lastCall[1]).toEqual({ maxWait: 10000, timeout: 30000 });
});

test("HQ assigns a manager multiple sites and regions and rejects invalid sites", async () => {
  const payload = { name: 'Multi Manager', email: 'multi@test.com', password: 'Unique-password-123', role: 'BRANCH_MANAGER', siteIds: ['br1', 'br2'], regionAccess: ['NORTHERN'] };
  prisma.user.create.mockResolvedValue({ id: 'multi' });
  expect((await request(app).post('/staff').set('x-role', 'HQ_ADMIN').send(payload)).status).toBe(201);
  expect(prisma.user.create.mock.lastCall[0].data).toMatchObject({ siteIds: ['br1', 'br2'], regionAccess: ['NORTHERN', 'CENTRAL', 'EC'], allSites: false });
  expect((await request(app).post('/staff').set('x-role', 'HQ_ADMIN').send({ ...payload, siteIds: ['missing'] })).status).toBe(400);
  expect((await request(app).post('/staff').set('x-role', 'BRANCH_MANAGER').send(payload)).status).toBe(403);
});
test("manager can give technicians multiple sites or all sites and revoke all-site access", async () => {
  prisma.user.findFirst.mockResolvedValue({ id: 'tech', role: 'STAFF', branchId: 'br1' });
  prisma.user.updateMany.mockResolvedValue({ count: 1 });
  prisma.user.findUnique.mockResolvedValue({ id: 'tech' });
  for (const access of [{ siteIds: ['br1', 'br2'], allSites: false }, { siteIds: [], allSites: true }, { siteIds: ['br2'], allSites: false }]) {
    expect((await request(app).post('/assign').set('x-role', 'BRANCH_MANAGER').send({ technicianId: 'tech', ...access })).status).toBe(200);
    expect(prisma.user.updateMany.mock.lastCall[0].data).toMatchObject(access);
  }
});
test("editing identity preserves existing multiple-site grants", async () => {
  prisma.user.findFirst.mockResolvedValue({ id: 'tech', name: 'Tech', email: 'tech@test.com', role: 'STAFF', branchId: 'br1', siteIds: ['br1', 'br2'], allSites: false });
  prisma.user.updateMany.mockResolvedValue({ count: 1 });
  prisma.user.findUnique.mockResolvedValue({ id: 'tech' });
  expect((await request(app).patch('/staff/tech').set('x-role', 'HQ_ADMIN').send({ name: 'New Name' })).status).toBe(200);
  expect(prisma.user.updateMany.mock.lastCall[0].data.siteIds).toEqual(['br1', 'br2']);
});
test("CSV accepts semicolon sites and wildcard technician access", async () => {
  const input = 'name,email,password,role,site_code,region\nManager,m@test.com,Unique-password-123,BRANCH_MANAGER,BR1;BR2,CENTRAL;EC\nTech,t@test.com,Unique-password-123,STAFF,*,\n';
  const response = await request(app).post('/import').set('x-role', 'HQ_ADMIN').send({ csv: input, preview: true });
  expect(response.status).toBe(200);
  expect(response.body.staff[0].siteIds).toEqual(['br1', 'br2']);
  expect(response.body.staff[1].allSites).toBe(true);
});
