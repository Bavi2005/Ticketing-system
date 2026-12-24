// Creates throw-away accounts. Refuses any database not named *test*.
const path = require("path");
const backend = path.join(__dirname, "..", "backend");
const password = "Browser-test-1";
module.exports = async () => {
  if (!/test/i.test(new URL(process.env.DATABASE_URL).pathname))
    throw new Error("Refusing to run: DATABASE_URL must point at a *test* database");
  const prisma = require(path.join(backend, "src/utils/prisma"));
  const passwordHash = await require(require.resolve("bcryptjs", { paths: [backend] })).hash(password, 4);
  await prisma.ticket.deleteMany();
  await prisma.operator.deleteMany();
  await prisma.user.deleteMany();
  await prisma.branch.deleteMany();
  const site = await prisma.branch.create({ data: { code: "E2E", name: "Menara Test", zone: "CENTRAL" } });
  const at = { branchId: site.id, siteIds: [site.id], zone: "CENTRAL" };
  for (const [email, name, role, extra] of [
    ["tech@e2e.test", "Tara Technician", "STAFF", at],
    ["tech2@e2e.test", "Tariq Technician", "STAFF", at],
    ["manager@e2e.test", "Mina Manager", "BRANCH_MANAGER", { ...at, regionAccess: ["CENTRAL"] }],
    ["hq@e2e.test", "Hadi HQ", "HQ_ADMIN", {}],
    ["operator@e2e.test", "Ola Operator", "OPERATOR", {}],
  ]) await prisma.user.create({ data: { email, name, role, passwordHash, ...extra } });
  await prisma.$disconnect();
};
module.exports.password = password;
