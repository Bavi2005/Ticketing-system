const express = require("express");
const request = require("supertest");
process.env.DATABASE_URL ||= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ||= "ticketing-unit-test-secret";
jest.mock("../src/utils/prisma", () => ({
  ticket: {
    deleteMany: jest.fn(),
    delete: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  branch: { findMany: jest.fn(), findUnique: jest.fn() },
  user: {
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  ticketComment: { create: jest.fn() },
  attachment: { findMany: jest.fn() },
  deletionAudit: { create: jest.fn(), createMany: jest.fn(), findMany: jest.fn() },
  $transaction: jest.fn(),
}));
const prisma = require("../src/utils/prisma");
const controller = require("../src/controllers/ticketController");
const authController = require("../src/controllers/authController");
const bcrypt = require("bcryptjs");
const { scope, filters, missed } = require("../src/utils/ticketing");
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.user = {
    id: "alice",
    role: req.headers["x-role"] || "STAFF",
    branchId: "pahang",
    branch: { id: "pahang", name: "Pahang", zone: "CENTRAL" },
  };
  next();
});
app.get("/dashboard", controller.dashboard);
app.get("/tickets", controller.list);
app.get("/assignments", controller.assignments);
app.delete("/tickets", controller.deleteAll);
app.delete("/tickets/:id", controller.deleteOne);
app.get("/deletion-log", controller.deletionLog);
app.post("/tickets", controller.create);
app.patch("/tickets/:id", controller.update);
app.post("/tickets/:id/comments", controller.comment);
app.get("/metadata", controller.metadata);
app.put("/profile", authController.updateProfile);
app.use((e, req, res, next) =>
  res.status(e.status || 500).json({ message: e.message }),
);
const ticket = {
  id: "t1",
  title: "Cooling failure",
  branchId: "pahang",
  branch: { id: "pahang", name: "Pahang" },
  category: "HVAC",
  status: "IN_PROGRESS",
  priority: "HIGH",
  responseDueAt: new Date("2026-09-10T04:00:00Z"),
  updatedAt: new Date("2026-09-10T00:00:00Z"),
  resolutionDueAt: new Date("2026-09-10T12:00:00Z"),
  createdAt: new Date("2026-09-09T20:00:00Z"),
  comments: [
    { id: "private", internal: true },
    { id: "public", internal: false },
  ],
};
beforeEach(() => {
  jest.resetAllMocks();
  prisma.ticket.findMany.mockResolvedValue([ticket]);
  prisma.branch.findMany.mockResolvedValue([]);
  prisma.user.findMany.mockResolvedValue([]);
  prisma.attachment.findMany.mockResolvedValue([]);
  prisma.ticket.updateMany.mockResolvedValue({ count: 1 });
  prisma.$transaction.mockImplementation((fn) => fn(prisma));
});
test("staff have site and personal scope, managers have region scope, HQ has company scope; missing identity fails closed", () => {
  expect(scope({ role: "STAFF", branchId: "pahang", id: "alice" })).toEqual({
    OR: [{ requesterId: "alice" }, { assigneeId: "alice" }, { branchId: { in: ["pahang"] } }],
  });
  expect(scope({ role: "BRANCH_MANAGER", branchId: "pahang", zone: "CENTRAL" })).toEqual({
    branch: { OR: [{ id: { in: ["pahang"] } }, { zone: { in: ["CENTRAL"] } }] },
  });
  expect(scope({ role: "HQ_ADMIN" })).toEqual({});
  expect(scope({ role: "STAFF" }).OR[0].requesterId).toBe("__NO_USER__");
  expect(scope({ role: "BRANCH_MANAGER" }).branch.OR).toEqual([{ id: { in: [] } }, { zone: { in: [] } }]);
  expect(scope({ role: "UNKNOWN" })).toEqual({ id: "__NO_ACCESS__" });
});
test("list and dashboard cannot override requester scope through a query", async () => {
  for (const path of ["/tickets", "/dashboard"]) {
    expect((await request(app).get(`${path}?branchId=sabah`)).status).toBe(200);
    expect(prisma.ticket.findMany.mock.lastCall[0].where).toEqual({
      OR: [{ requesterId: "alice" }, { assigneeId: "alice" }, { branchId: { in: ["pahang"] } }],
      AND: [{ branchId: "sabah" }],
    });
  }
});
test("staff never receive internal comments or other requesters email addresses", async () => {
  const r = await request(app).get("/tickets");
  expect(r.body[0].comments).toEqual([{ id: "public", internal: false }]);
  expect(
    prisma.ticket.findMany.mock.lastCall[0].include.requester.select.email,
  ).toBeUndefined();
});
test("completed tickets resolved after their deadline still count as missed SLA", () => {
  expect(
    missed({
      ...ticket,
      status: "RESOLVED",
      resolvedAt: new Date("2026-09-10T13:00:00Z"),
    }),
  ).toBe(true);
  expect(
    missed({
      ...ticket,
      status: "CLOSED",
      resolvedAt: new Date("2026-09-10T12:00:00Z"),
    }),
  ).toBe(false);
});
test("Malaysia date range includes the entire end date, rejects invalid dates and inverted ranges", () => {
  const where = filters(
    { from: "2026-09-01", to: "2026-09-30" },
    { role: "HQ_ADMIN" },
  );
  expect(where.createdAt.gte.toISOString()).toBe("2026-08-31T16:00:00.000Z");
  expect(where.createdAt.lt.toISOString()).toBe("2026-09-30T16:00:00.000Z");
  expect(() => filters({ from: "2026-02-30" }, {})).toThrow("Invalid date");
  expect(() => filters({ from: "2026-09-30", to: "2026-09-01" }, {})).toThrow(
    "Start date",
  );
});
test("all five totals, category drilldowns and graph outcomes reconcile", async () => {
  prisma.ticket.findMany.mockResolvedValue([
    ticket,
    {
      ...ticket,
      id: "t2",
      status: "RESOLVED",
      resolvedAt: new Date("2026-09-10T11:00:00Z"),
    },
  ]);
  const r = await request(app).get("/dashboard?metric=resolved");
  expect(r.body).toMatchObject({
    total: 2,
    unresolved: 1,
    resolved: 1,
    missed: 1,
    within: 1,
  });
  expect(r.body.categories[0]).toEqual({ name: "HVAC", count: 1 });
  expect(r.body.trend).toEqual([
    { date: "2026-09-10", resolved: 1, unresolved: 1 },
  ]);
});
test("staff cannot override their assigned branch and new tickets start in progress", async () => {
  prisma.branch.findUnique.mockImplementation(async ({ where }) => ({ id: where.id, name: where.id, zone: "CENTRAL" }));
  prisma.ticket.create.mockResolvedValue(ticket);
  const payload = {
    title: "Camera offline",
    description: "Loading bay",
    category: "CCTV",
    priority: "HIGH",
    branchId: "pahang",
    zone: "CENTRAL",
    requesterId: "someone-else",
  };
  expect((await request(app).post("/tickets").send(payload)).status).toBe(201);
  expect(prisma.ticket.create.mock.lastCall[0].data).toMatchObject({
    branchId: "pahang",
    requesterId: "alice",
    status: "IN_PROGRESS",
  });
  expect(
    (
      await request(app)
        .post("/tickets")
        .send({ ...payload, branchId: "sabah" })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .post("/tickets")
        .send({ ...payload, zone: "EC" })
    ).status,
  ).toBe(400);
});
test("invalid category and prototype priority values cannot create tickets", async () => {
  for (const payload of [
    { category: "Electrical" },
    { priority: "constructor" },
  ]) {
    expect(
      (
        await request(app)
          .post("/tickets")
          .send({
            title: "Test",
            description: "Test",
            category: "HVAC",
            priority: "HIGH",
            zone: "CENTRAL",
            ...payload,
          })
      ).status,
    ).toBe(400);
  }
  expect(prisma.ticket.create).not.toHaveBeenCalled();
});
test("existing BAS tickets appear alongside new CACS tickets", async () => {
  prisma.ticket.findMany.mockResolvedValue([{ ...ticket, category: "BAS" }, { ...ticket, category: "CACS" }]);
  const list = await request(app).get("/tickets?category=CACS");
  expect(list.body.map((item) => item.category)).toEqual(["CACS", "CACS"]);
  expect(prisma.ticket.findMany.mock.lastCall[0].where.category).toEqual({ in: ["CACS", "BAS"] });
  const dashboard = await request(app).get("/dashboard");
  expect(dashboard.body.categories.find((item) => item.name === "CACS").count).toBe(2);
});
test("assignment metadata lists active technicians only", async () => {
  const result = await request(app).get("/metadata").set("x-role", "BRANCH_MANAGER");
  expect(result.status).toBe(200);
  expect(prisma.user.findMany.mock.lastCall[0].where).toEqual({ role: "STAFF", accessEnabled: true });
});
test.each([["HQ", "HQ_ADMIN"], ["SITE_MANAGER", "BRANCH_MANAGER"]])(
  "ticket creation routes an escalation to %s",
  async (escalationTarget, role) => {
    prisma.branch.findUnique.mockResolvedValue({ id: "pahang", zone: "CENTRAL" });
    prisma.user.findFirst.mockResolvedValueOnce({ id: "recipient" });
    prisma.ticket.create.mockResolvedValue(ticket);
    // Parse the real multipart field payload at the same boundary as the ticket router.
    const multipartApp = express();
    multipartApp.use(require("multer")().none(), app);
    const create = () => request(multipartApp).post("/tickets")
      .field("title", "System failure").field("description", "Please inspect")
      .field("category", "CACS").field("zone", "CENTRAL").field("escalationTarget", escalationTarget);
    expect((await create()).status).toBe(201);
    const { where } = prisma.user.findFirst.mock.lastCall[0];
    expect(where).toMatchObject({ role, accessEnabled: true });
    if (role === "BRANCH_MANAGER") expect(where.OR).toEqual([{ siteIds: { has: "pahang" } }, { branchId: "pahang" }]);
    expect(prisma.ticket.create.mock.lastCall[0].data).toMatchObject({
      category: "CACS", assigneeId: "recipient", escalatedAt: expect.any(Date),
    });
    expect((await create()).status).toBe(400);
    // With no manager at the site itself, a regional manager is looked for next.
    if (role === "BRANCH_MANAGER")
      expect(prisma.user.findFirst.mock.lastCall[0].where.OR).toContainEqual({ regionAccess: { has: "CENTRAL" } });
    expect(prisma.ticket.create).toHaveBeenCalledTimes(1);
  },
);
test("out-of-scope IDs cannot be updated or commented on", async () => {
  prisma.ticket.findFirst.mockResolvedValue(null);
  expect(
    (await request(app).patch("/tickets/other").send({ status: "CLOSED" }))
      .status,
  ).toBe(404);
  expect(
    (
      await request(app)
        .post("/tickets/other/comments")
        .send({ message: "Leak" })
    ).status,
  ).toBe(404);
  expect(prisma.ticket.findFirst.mock.lastCall[0].where).toEqual({
    id: "other",
    OR: [{ requesterId: "alice" }, { assigneeId: "alice" }, { branchId: { in: ["pahang"] } }],
  });
  expect(prisma.ticket.update).not.toHaveBeenCalled();
  expect(prisma.ticketComment.create).not.toHaveBeenCalled();
});
test("staff can resolve but cannot close or assign tickets or post internal notes", async () => {
  prisma.ticket.findFirst.mockResolvedValue(ticket);
  expect(
    (await request(app).patch("/tickets/t1").send({ status: "RESOLVED" }))
      .status,
  ).toBe(200);
  prisma.ticketComment.create.mockResolvedValue({});
  expect(
    (await request(app).patch("/tickets/t1").send({ status: "CLOSED" })).status,
  ).toBe(403);
  expect(
    (
      await request(app)
        .post("/tickets/t1/comments")
        .send({ message: "Update", internal: true })
    ).status,
  ).toBe(201);
  expect(prisma.ticketComment.create.mock.lastCall[0].data.internal).toBe(
    false,
  );
});
test("profile update changes own name, email and password with current password", async () => {
  const hash = await bcrypt.hash("oldpass1", 4);
  prisma.user.findUnique
    .mockResolvedValueOnce({
      id: "alice",
      email: "old@test.com",
      name: "Old Name",
      role: "STAFF",
      branchId: "pahang",
      branch: { id: "pahang", name: "Pahang" },
      passwordHash: hash,
    })
    .mockResolvedValueOnce(null);
  prisma.user.update.mockResolvedValue({
    id: "alice",
    email: "new@test.com",
    name: "New Name",
    role: "STAFF",
    branchId: "pahang",
    branch: { id: "pahang", name: "Pahang" },
  });
  const r = await request(app).put("/profile").send({
    name: "New Name",
    email: "new@test.com",
    currentPassword: "oldpass1",
    newPassword: "newpass1",
  });
  expect(r.status).toBe(200);
  expect(r.body.user).toMatchObject({
    email: "new@test.com",
    name: "New Name",
  });
  expect(r.body.user.passwordHash).toBeUndefined();
  expect(r.body.token).toBeTruthy();
  expect(prisma.user.update.mock.lastCall[0].data.passwordHash).toBeTruthy();
});
test("profile update rejects duplicate email and wrong current password", async () => {
  const hash = await bcrypt.hash("oldpass1", 4);
  prisma.user.findUnique
    .mockResolvedValueOnce({
      id: "alice",
      email: "old@test.com",
      name: "Old Name",
      role: "STAFF",
      passwordHash: hash,
    })
    .mockResolvedValueOnce({ id: "bob", email: "taken@test.com" });
  expect(
    (
      await request(app).put("/profile").send({
        email: "taken@test.com",
      })
    ).status,
  ).toBe(409);
  prisma.user.findUnique.mockResolvedValueOnce({
    id: "alice",
    email: "old@test.com",
    name: "Old Name",
    role: "STAFF",
    passwordHash: hash,
  });
  expect(
    (
      await request(app).put("/profile").send({
        currentPassword: "wrongpass",
        newPassword: "newpass1",
      })
    ).status,
  ).toBe(401);
  expect(prisma.user.update).not.toHaveBeenCalled();
});
test("reopening clears completion timestamps and reassignment cannot cross branch boundaries", async () => {
  prisma.ticket.findFirst.mockResolvedValue({
    ...ticket,
    status: "CLOSED",
    resolvedAt: new Date(),
    closedAt: new Date(),
  });
  prisma.ticket.update.mockResolvedValue(ticket);
  expect(
    (
      await request(app)
        .patch("/tickets/t1")
        .set("x-role", "BRANCH_MANAGER")
        .send({ status: "IN_PROGRESS" })
    ).status,
  ).toBe(200);
  expect(prisma.ticket.updateMany.mock.lastCall[0].data).toMatchObject({
    resolvedAt: null,
    closedAt: null,
  });
  prisma.user.findFirst.mockResolvedValue(null);
  expect(
    (
      await request(app)
        .patch("/tickets/t1")
        .set("x-role", "BRANCH_MANAGER")
        .send({ assigneeId: "other-branch" })
    ).status,
  ).toBe(400);
});
test("HQ reads all branches and receives internal notes", async () => {
  const r = await request(app).get("/tickets").set("x-role", "HQ_ADMIN");
  expect(r.body[0].comments).toHaveLength(2);
  expect(prisma.ticket.findMany.mock.lastCall[0].where).toEqual({});
});

test("manager list and dashboard retain region boundaries", async () => {
  for (const path of ["/tickets", "/dashboard"]) {
    await request(app)
      .get(`${path}?branchId=sabah`)
      .set("x-role", "BRANCH_MANAGER");
    expect(prisma.ticket.findMany.mock.lastCall[0].where).toEqual({
      branch: { OR: [{ id: { in: ["pahang"] } }, { zone: { in: ["CENTRAL"] } }] },
      AND: [{ branchId: "sabah" }],
    });
  }
});

test("staff can comment on their own submission to another branch", async () => {
  prisma.ticket.findFirst.mockResolvedValue({
    ...ticket,
    requesterId: "alice",
    branchId: "sabah",
  });
  prisma.ticketComment.create.mockResolvedValue({ id: "comment" });
  expect(
    (
      await request(app)
        .post("/tickets/t1/comments")
        .send({ message: "Any update?" })
    ).status,
  ).toBe(201);
  expect(prisma.ticket.findFirst.mock.lastCall[0].where).toEqual({
    id: "t1",
    OR: [{ requesterId: "alice" }, { assigneeId: "alice" }, { branchId: { in: ["pahang"] } }],
  });
});

test("waiting freezes SLA and resuming credits the exact pause once", async () => {
  const since = new Date(Date.now() - 3600000);
  const waiting = {
    ...ticket,
    status: "WAITING",
    waitingSince: since,
    resolutionDueAt: new Date(since.getTime() + 1000),
  };
  expect(missed(waiting, new Date())).toBe(false);
  prisma.ticket.findFirst.mockResolvedValue(waiting);
  expect(
    (await request(app).patch("/tickets/t1").send({ status: "IN_PROGRESS" }))
      .status,
  ).toBe(200);
  const data = prisma.ticket.updateMany.mock.lastCall[0].data;
  expect(data.waitingSince).toBeNull();
  expect(data.resolutionDueAt - waiting.resolutionDueAt).toBeGreaterThanOrEqual(
    3600000,
  );
  expect(prisma.ticket.updateMany.mock.lastCall[0].where.updatedAt).toEqual(
    ticket.updatedAt,
  );
  prisma.ticket.updateMany.mockResolvedValue({ count: 0 });
  expect(
    (await request(app).patch("/tickets/t1").send({ status: "IN_PROGRESS" }))
      .status,
  ).toBe(409);
});
test("managers can retain their own site and escalate to HQ but cannot move to other sites", async () => {
  prisma.ticket.findFirst.mockResolvedValue(ticket);
  prisma.branch.findUnique.mockResolvedValue({
    id: "sabah",
    name: "Sabah",
    zone: "EC",
  });
  expect(
    (
      await request(app)
        .patch("/tickets/t1")
        .set("x-role", "BRANCH_MANAGER")
        .send({ branchId: "sabah" })
    ).status,
  ).toBe(403);
  prisma.branch.findUnique.mockResolvedValue({
    id: "pahang",
    name: "Own site",
    zone: "CENTRAL",
  });
  expect(
    (
      await request(app)
        .patch("/tickets/t1")
        .set("x-role", "BRANCH_MANAGER")
        .send({ branchId: "pahang" })
    ).status,
  ).toBe(200);
  prisma.user.findFirst.mockResolvedValue({ id: "hq" });
  expect(
    (
      await request(app)
        .patch("/tickets/t1")
        .set("x-role", "BRANCH_MANAGER")
        .send({ escalateToHq: true })
    ).status,
  ).toBe(200);
  expect(prisma.ticket.updateMany.mock.lastCall[0].data.assigneeId).toBe("hq");
  expect(
    (
      await request(app)
        .patch("/tickets/t1")
        .set("x-role", "BRANCH_MANAGER")
        .send({ status: "CLOSED" })
    ).status,
  ).toBe(400);
});
test("legacy statuses cannot be selected", async () => {
  prisma.ticket.findFirst.mockResolvedValue(ticket);
  expect(
    (
      await request(app)
        .patch("/tickets/t1")
        .set("x-role", "HQ_ADMIN")
        .send({ status: "NEW" })
    ).status,
  ).toBe(400);
});

test("HQ reassignment clears escalation and accepts technicians at another site", async () => {
  prisma.ticket.findFirst.mockResolvedValue({ ...ticket, assigneeId: "hq", escalatedAt: new Date() });
  prisma.user.findFirst.mockResolvedValue({ id: "alice", role: "STAFF", branchId: "other-site" });
  const result = await request(app).patch("/tickets/t1").set("x-role", "HQ_ADMIN").send({ assigneeId: "alice" });
  expect(result.status).toBe(200);
  expect(prisma.ticket.updateMany.mock.lastCall[0].data).toEqual({ assigneeId: "alice", escalatedAt: null });
  expect(prisma.user.findFirst.mock.lastCall[0].where).toMatchObject({ accessEnabled: true, OR: [{ role: "HQ_ADMIN" }, { role: "STAFF" }] });
});
test("HQ hands a ticket back to the site manager and ends the escalation; a technician escalation starts one", async () => {
  prisma.ticket.findFirst.mockResolvedValue({ ...ticket, assigneeId: "hq", escalatedAt: new Date() });
  prisma.user.findFirst.mockResolvedValue({ id: "manager" });
  const back = await request(app).patch("/tickets/t1").set("x-role", "HQ_ADMIN").send({ escalateToManager: true });
  expect(back.status).toBe(200);
  expect(prisma.ticket.updateMany.mock.lastCall[0].data).toEqual({ assigneeId: "manager", escalatedAt: null });
  prisma.ticket.findFirst.mockResolvedValue({ ...ticket, assigneeId: "alice" });
  expect((await request(app).patch("/tickets/t1").send({ escalateToManager: true })).status).toBe(200);
  expect(prisma.ticket.updateMany.mock.lastCall[0].data).toEqual({ assigneeId: "manager", escalatedAt: expect.any(Date) });
});
test("technician cannot change a ticket assigned to HQ, but can after reassignment", async () => {
  prisma.ticket.findFirst.mockResolvedValue({ ...ticket, assigneeId: "hq" });
  expect((await request(app).patch("/tickets/t1").send({ status: "RESOLVED" })).status).toBe(403);
  expect(prisma.ticket.updateMany).not.toHaveBeenCalled();
  prisma.ticket.findFirst.mockResolvedValue({ ...ticket, assigneeId: "alice" });
  expect((await request(app).patch("/tickets/t1").send({ status: "RESOLVED" })).status).toBe(200);
});
test("assignment inbox uses current owner and excludes completed tickets regardless of report filters", async () => {
  const result = await request(app).get("/assignments?from=2099-01-01&assigneeId=hq&status=CLOSED");
  expect(result.status).toBe(200);
  expect(prisma.ticket.findMany.mock.lastCall[0].where).toEqual({ assigneeId: "alice", status: { notIn: ["RESOLVED", "CLOSED"] } });
  expect(result.body[0].comments).toHaveLength(1);
});
test("only HQ and operator can delete individual tickets with an archived snapshot", async () => {
  for (const role of ["STAFF", "BRANCH_MANAGER"])
    expect((await request(app).delete("/tickets/t1").set("x-role", role)
      .send({ confirmation: "DELETE TICKET" })).status).toBe(403);
  expect((await request(app).delete("/tickets/t1").set("x-role", "HQ_ADMIN").send({})).status).toBe(400);
  prisma.ticket.findUnique.mockResolvedValue({ ...ticket, reference: "ENG-123", comments: [
    { id: "c1", message: "Repair completed", internal: false, createdAt: new Date() },
  ] });
  prisma.ticket.delete.mockResolvedValue(ticket);
  for (const role of ["HQ_ADMIN", "OPERATOR"]) {
    const res = await request(app).delete("/tickets/t1").set("x-role", role)
      .send({ confirmation: "DELETE TICKET" });
    expect(res.status).toBe(200);
    expect(prisma.deletionAudit.create.mock.lastCall[0].data).toMatchObject({
      actorRole: role, subjectType: "TICKET", subjectId: "t1",
      details: { ticket: { id: "t1" }, comments: [{ id: "c1", message: "Repair completed" }] },
    });
  }
  expect(prisma.ticket.delete).toHaveBeenCalledWith({ where: { id: "t1" } });
});

test("archive failure prevents any ticket deletion", async () => {
  prisma.ticket.findUnique.mockResolvedValue({ ...ticket, reference: "ENG-123" });
  prisma.deletionAudit.create.mockRejectedValueOnce(new Error("audit store unavailable"));
  const response = await request(app).delete("/tickets/t1").set("x-role", "HQ_ADMIN")
    .send({ confirmation: "DELETE TICKET" });
  expect(response.status).toBe(500);
  expect(prisma.ticket.delete).not.toHaveBeenCalled();
});

test("only operators can read deletion history", async () => {
  for (const role of ["STAFF", "BRANCH_MANAGER", "HQ_ADMIN"]) {
    expect((await request(app).get("/deletion-log").set("x-role", role)).status).toBe(403);
  }
  expect(prisma.deletionAudit.findMany).not.toHaveBeenCalled();
  const history = [{ id: "deleted-ticket", subjectType: "TICKET" }, { id: "deleted-user", subjectType: "USER" }];
  prisma.deletionAudit.findMany.mockResolvedValue(history);
  const result = await request(app).get("/deletion-log").set("x-role", "OPERATOR");
  expect(result.status).toBe(200);
  expect(result.body).toEqual(history);
  expect(prisma.deletionAudit.findMany).toHaveBeenCalledWith({
    take: 100, orderBy: { createdAt: "desc" },
  });
});

test("operator bulk deletion archives every ticket; HQ cannot bulk-delete all", async () => {
  for (const role of ["STAFF", "BRANCH_MANAGER", "HQ_ADMIN"])
    expect((await request(app).delete("/tickets").set("x-role", role)
      .send({ confirmation: "DELETE ALL TICKETS" })).status).toBe(403);
  expect((await request(app).delete("/tickets").set("x-role", "OPERATOR").send({})).status).toBe(400);
  prisma.ticket.findMany.mockResolvedValue([{ ...ticket, reference: "ENG-123" }]);
  prisma.ticket.deleteMany.mockResolvedValue({ count: 1 });
  const result = await request(app).delete("/tickets").set("x-role", "OPERATOR")
    .send({ confirmation: "DELETE ALL TICKETS" });
  expect(result.status).toBe(200);
  expect(result.body.count).toBe(1);
  expect(prisma.deletionAudit.createMany.mock.lastCall[0].data[0].subjectType).toBe("TICKET");
  expect(prisma.ticket.deleteMany).toHaveBeenCalledWith({});
});

test("manager region access covers every tower in multiple regions but denies other regions", () => {
  const { canAccessSite, siteScope } = require('../src/utils/ticketing');
  const manager = { role: 'BRANCH_MANAGER', branchId: 'tower1', branch: { zone: 'CENTRAL' }, regionAccess: ['EC'] };
  expect(canAccessSite(manager, { id: 'tower2', zone: 'CENTRAL' })).toBe(true);
  expect(canAccessSite(manager, { id: 'east-site', zone: 'EC' })).toBe(true);
  expect(canAccessSite(manager, { id: 'south-site', zone: 'SOUTHERN' })).toBe(false);
  expect(siteScope(manager).OR[1].zone.in).toEqual(['EC', 'CENTRAL']);
});
test("technicians have selected sites or all sites while unknown roles remain denied", () => {
  const { canAccessSite } = require('../src/utils/ticketing');
  const tech = { role: 'STAFF', siteIds: ['tower1', 'east-site'] };
  expect(canAccessSite(tech, { id: 'east-site', zone: 'EC' })).toBe(true);
  expect(canAccessSite(tech, { id: 'tower2', zone: 'CENTRAL' })).toBe(false);
  expect(scope({ ...tech, allSites: true })).toEqual({});
  expect(scope({ role: 'UNKNOWN', allSites: true })).toEqual({ id: '__NO_ACCESS__' });
});
test("manager can move a ticket to another tower within their region", async () => {
  prisma.ticket.findFirst.mockResolvedValue(ticket);
  prisma.branch.findUnique.mockResolvedValue({ id: 'tower2', zone: 'CENTRAL' });
  const response = await request(app).patch('/tickets/t1').set('x-role', 'BRANCH_MANAGER').send({ branchId: 'tower2' });
  expect(response.status).toBe(200);
  expect(prisma.ticket.updateMany.mock.lastCall[0].data.branchId).toBe('tower2');
});
