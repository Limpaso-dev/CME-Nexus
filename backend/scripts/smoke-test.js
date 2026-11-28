// End-to-end check of the REST API the frontend uses, against a running server.
// It creates its own users and content, verifies the JSON shapes the frontend
// reads, then deletes everything it created.
//
// Usage: API_URL=http://localhost:5000/api npm run test:smoke
// Needs DATABASE_URL for the same database (to promote a test admin and clean up).
import "dotenv/config";
import { prisma } from "../src/config/db.js";

const API = (process.env.API_URL || "http://localhost:5000/api").replace(/\/+$/, "");
const ROOT = API.replace(/\/api$/, "");
const RUN = Date.now().toString(36);

const failures = [];
let passed = 0;

const check = (name, condition, detail) => {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` -> ${JSON.stringify(detail).slice(0, 300)}`}`);
  }
};

const call = async (method, path, { token, json, form } = {}) => {
  const headers = {};
  let body;

  if (token) headers.Authorization = `Bearer ${token}`;
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  }
  if (form) {
    body = new FormData();
    for (const [key, value] of Object.entries(form)) body.append(key, value);
  }

  const response = await fetch(`${API}${path}`, { method, headers, body });
  const type = response.headers.get("content-type") || "";
  const data = type.includes("application/json") ? await response.json() : await response.arrayBuffer();
  return { status: response.status, data, type };
};

const waitForServer = async () => {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetch(`${ROOT}/`);
      if (response.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
};

const learner = { name: "Smoke Learner", email: `smoke-learner-${RUN}@example.test`, password: "smoke-pass-123", profession: "Nurse", organization: "Test Hospital" };
const admin = { name: "Smoke Admin", email: `smoke-admin-${RUN}@example.test`, password: "smoke-pass-456" };
const sessionForm = {
  title: `Smoke session ${RUN}`,
  description: "Session for the smoke test",
  discipline: "Hematology",
  topic: "Anaemia work-up",
  speaker: "Dr Smoke",
  summary: "",
  keywords: "ELISA, PCR",
  eventDate: "2026-11-20",
  fileUrl: "https://example.com/slides.pdf",
  contentType: "pdf",
  learningMode: "session",
  credits: "5",
  minCompletionMinutes: "1",
  isLiveEvent: "false",
  modules: "[]"
};

const run = async () => {
  console.log(`Smoke test against ${API}`);
  check("server answers health check", await waitForServer());

  // Accounts
  console.log("accounts");
  let res = await call("POST", "/auth/register", { json: learner });
  check("register learner -> 201", res.status === 201 && res.data.user?.id, res.data);
  res = await call("POST", "/auth/register", { json: learner });
  check("duplicate email -> 400", res.status === 400 && res.data.message === "Email already in use", res.data);
  res = await call("POST", "/auth/register", { json: { ...learner, email: "bad-email" } });
  check("invalid email -> 400", res.status === 400, res.data);
  res = await call("POST", "/auth/register", { json: admin });
  check("register admin candidate -> 201", res.status === 201, res.data);
  await prisma.user.update({ where: { email: admin.email }, data: { role: "admin" } });

  res = await call("POST", "/auth/login", { json: { email: learner.email.toUpperCase(), password: learner.password } });
  check("learner login (email case-insensitive)", res.status === 200 && res.data.token && res.data.role === "user" && res.data.data?.token, res.data);
  const learnerToken = res.data.token;
  res = await call("POST", "/auth/login", { json: { email: admin.email, password: admin.password } });
  check("admin login returns role admin", res.status === 200 && res.data.role === "admin", res.data);
  const adminToken = res.data.token;
  res = await call("POST", "/auth/login", { json: { email: learner.email, password: "wrong-password" } });
  check("wrong password -> 400", res.status === 400, res.data);

  res = await call("GET", "/auth/me", { token: learnerToken });
  check("/auth/me returns _id and no password", res.status === 200 && res.data._id && res.data.password === undefined && res.data.profession === "Nurse", res.data);
  res = await call("GET", "/auth/me");
  check("/auth/me without token -> 401", res.status === 401, res.data);

  // Content
  console.log("content");
  res = await call("POST", "/content", { token: learnerToken, form: sessionForm });
  check("learner cannot create content -> 403", res.status === 403, res.data);
  res = await call("POST", "/content", { token: adminToken, form: { ...sessionForm, fileUrl: "" } });
  check("session without file or URL -> 400", res.status === 400 && /Session content requires/.test(res.data.message), res.data);

  res = await call("POST", "/content", { token: adminToken, form: sessionForm });
  check("admin creates session (multipart) -> 201", res.status === 201 && res.data._id && res.data.credits === 5, res.data);
  const sessionId = res.data._id;
  check("create response keeps keywords and createdBy id", JSON.stringify(res.data.keywords) === JSON.stringify(["ELISA", "PCR"]) && typeof res.data.createdBy === "string", res.data);

  res = await call("POST", "/content", {
    token: adminToken,
    form: {
      title: `Smoke course ${RUN}`,
      contentType: "notes",
      learningMode: "course",
      credits: "2",
      discipline: "Microbiology",
      modules: JSON.stringify([
        { title: "Module A", content: "Read A", estimatedMinutes: 1 },
        { title: "Module B", content: "Read B", estimatedMinutes: 1 }
      ])
    }
  });
  check("admin creates course with 2 modules", res.status === 201 && res.data.modules?.length === 2 && res.data.modules[0]._id, res.data);
  const courseId = res.data._id;
  const [moduleA, moduleB] = res.data.modules || [];

  res = await call("PUT", `/content/${courseId}`, {
    token: adminToken,
    form: {
      title: `Smoke course ${RUN} (edited)`,
      modules: JSON.stringify([
        { _id: moduleA?._id, title: "Module A (renamed)", content: "Read A", estimatedMinutes: 1 },
        { title: "Module C", content: "Read C about Leishmania", estimatedMinutes: 1 }
      ])
    }
  });
  const updatedModules = res.data.modules || [];
  check("update keeps module A id, drops B, adds C in order",
    res.status === 200 &&
    updatedModules.length === 2 &&
    updatedModules[0]._id === moduleA?._id &&
    updatedModules[0].title === "Module A (renamed)" &&
    updatedModules[1].title === "Module C" &&
    !updatedModules.some((module) => module._id === moduleB?._id),
    res.data);
  const moduleC = updatedModules[1];

  res = await call("GET", "/content", { token: learnerToken });
  const listed = Array.isArray(res.data) ? res.data.find((item) => item._id === sessionId) : null;
  check("list returns array with populated createdBy", res.status === 200 && listed?.createdBy?._id && listed.createdBy.name === admin.name, listed);

  const search = async (query) => {
    const response = await call("GET", `/content?${new URLSearchParams(query)}`, { token: learnerToken });
    return Array.isArray(response.data) ? response.data.map((item) => item._id) : [];
  };
  check("search matches keyword substring ('lis' in ELISA)", (await search({ search: "lis" })).includes(sessionId));
  check("search matches module text ('leishmania')", (await search({ search: "leishmania" })).includes(courseId));
  check("search treats % literally", !(await search({ search: "%" })).includes(sessionId));
  check("search treats regex characters literally", (await call("GET", "/content?search=(", { token: learnerToken })).status === 200);
  check("discipline filter is exact, case-insensitive", (await search({ discipline: "hematology" })).includes(sessionId) && !(await search({ discipline: "hema" })).includes(sessionId));
  check("topic filter is a substring match", (await search({ topic: "anaemia" })).includes(sessionId));
  check("contentType filter", !(await search({ contentType: "video" })).includes(sessionId));
  check("date range filter", (await search({ dateFrom: "2026-11-01", dateTo: "2026-11-30" })).includes(sessionId) && !(await search({ dateFrom: "2026-12-01" })).includes(sessionId));
  check("limit=1 returns one item", (await search({ limit: "1" })).length === 1);
  check("sort=eventDate works", (await call("GET", "/content?sort=eventDate", { token: learnerToken })).status === 200);

  res = await call("GET", `/content/${sessionId}`, { token: learnerToken });
  check("get one item", res.status === 200 && res.data._id === sessionId && res.data.createdBy?.email === admin.email, res.data);
  res = await call("GET", "/content/not-an-id", { token: learnerToken });
  check("invalid id -> 400", res.status === 400, res.data);
  res = await call("GET", "/content/00000000-0000-4000-8000-000000000000", { token: learnerToken });
  check("unknown id -> 404", res.status === 404, res.data);
  res = await call("GET", "/content");
  check("content requires login -> 401", res.status === 401, res.data);

  // Progress, credits, certificates
  console.log("progress and certificates");
  res = await call("POST", "/progress/complete", { token: learnerToken, json: { contentId: sessionId } });
  check("complete before time is met -> 400", res.status === 400 && res.data.progress?._id, res.data);
  await call("POST", "/progress/engagement", { token: learnerToken, json: { contentId: sessionId, seconds: 30 } });
  res = await call("POST", "/progress/engagement", { token: learnerToken, json: { contentId: sessionId, seconds: 999 } });
  check("engagement capped at 30 s per call, reaches 60 s / 100%", res.status === 200 && res.data.progress?.engagementSeconds === 60 && res.data.progress.percentComplete === 100, res.data);
  res = await call("POST", "/progress/engagement", { token: adminToken, json: { contentId: sessionId, seconds: 30 } });
  check("admins are not tracked -> 403", res.status === 403, res.data);

  const [first, second] = await Promise.all([
    call("POST", "/progress/complete", { token: learnerToken, json: { contentId: sessionId } }),
    call("POST", "/progress/complete", { token: learnerToken, json: { contentId: sessionId } })
  ]);
  const awarded = [first, second].filter((response) => response.data.awardedCredits === 5);
  check("two simultaneous completions award credits once", awarded.length === 1 && [first, second].some((response) => response.data.alreadyCompleted), [first.data, second.data]);
  const certificateId = (awarded[0] || first).data.certificateId;
  check("completion returns a 12-hex certificate id", /^[a-f0-9]{12}$/.test(certificateId || ""), certificateId);

  res = await call("POST", "/progress/complete", { token: learnerToken, json: { contentId: courseId } });
  check("course complete before modules -> 400", res.status === 400, res.data);
  res = await call("POST", "/progress/module", { token: learnerToken, json: { contentId: courseId, moduleId: moduleB?._id, seconds: 30 } });
  check("deleted module -> 404", res.status === 404, res.data);
  for (const module of [moduleA, moduleC]) {
    await call("POST", "/progress/module", { token: learnerToken, json: { contentId: courseId, moduleId: module?._id, seconds: 30 } });
    res = await call("POST", "/progress/module", { token: learnerToken, json: { contentId: courseId, moduleId: module?._id, seconds: 30 } });
  }
  check("both modules completed, 100%", res.status === 200 && res.data.progress?.completedModuleIds?.length === 2 && res.data.progress.percentComplete === 100 && res.data.message === "Module learning requirement completed", res.data);
  res = await call("POST", "/progress/complete", { token: learnerToken, json: { contentId: courseId } });
  check("course completion awards 2 credits", res.status === 200 && res.data.awardedCredits === 2 && res.data.totalCredits === 7, res.data);

  res = await call("GET", "/progress/mine", { token: learnerToken });
  const courseProgress = Array.isArray(res.data) ? res.data.find((entry) => entry.contentId?._id === courseId) : null;
  check("/progress/mine populates contentId with modules", courseProgress?.contentId?.title && courseProgress.contentId.modules?.length === 2 && courseProgress.moduleProgress?.length === 2, courseProgress);

  res = await call("GET", "/dashboard", { token: learnerToken });
  check("learner dashboard totals", res.status === 200 && res.data.totalCredits === 7 && res.data.completedSessions === 2 && res.data.certificates === 2 && res.data.recentProgress?.[0]?.contentId?.title, res.data);

  res = await call("GET", "/certificate/mine", { token: learnerToken });
  check("my certificates populate content title", res.status === 200 && res.data.length === 2 && res.data.every((cert) => cert.contentId?.title && cert.certificateId && cert._id), res.data);
  res = await call("GET", `/certificate/download/${certificateId}`, { token: learnerToken });
  check("certificate download with token -> PDF", res.status === 200 && res.type.includes("pdf"), { status: res.status, type: res.type });
  res = await call("GET", `/certificate/download/${certificateId}`);
  check("certificate download without token -> 401", res.status === 401, res.data);
  res = await call("GET", `/certificate/verify/${certificateId}`);
  check("public verify shows name and course", res.status === 200 && res.data.valid === true && res.data.user === learner.name && res.data.content === sessionForm.title, res.data);
  res = await call("GET", "/certificate/verify/000000000000");
  check("unknown certificate -> 404 valid:false", res.status === 404 && res.data.valid === false, res.data);

  // Discussions
  console.log("discussions");
  res = await call("POST", "/discussions", { token: learnerToken, json: { contentId: sessionId, message: "  First question  " } });
  check("post discussion -> 201 with populated author", res.status === 201 && res.data.userId?.name === learner.name && res.data.userId.role === "user" && res.data.message === "First question", res.data);
  const rootPostId = res.data._id;
  res = await call("POST", "/discussions", { token: learnerToken, json: { contentId: sessionId, parentId: rootPostId, message: "A reply" } });
  check("reply -> 201", res.status === 201 && res.data.parentId === rootPostId, res.data);
  res = await call("POST", "/discussions", { token: learnerToken, json: { contentId: courseId, parentId: rootPostId, message: "Wrong thread" } });
  check("reply to a post on other content -> 404", res.status === 404, res.data);
  res = await call("POST", "/discussions", { token: adminToken, json: { contentId: sessionId, message: "Admin post" } });
  check("admin posting -> 403", res.status === 403, res.data);
  res = await call("GET", `/discussions/${sessionId}`, { token: learnerToken });
  check("thread nests the reply", res.status === 200 && res.data.length === 1 && res.data[0].replies?.length === 1 && res.data[0].replies[0].userId?.name === learner.name, res.data);

  // Admin dashboard
  console.log("admin");
  res = await call("GET", "/dashboard/admin", { token: learnerToken });
  check("learner cannot open admin dashboard -> 403", res.status === 403, res.data);
  res = await call("GET", "/dashboard/admin", { token: adminToken });
  check("admin dashboard shape",
    res.status === 200 &&
    Number.isInteger(res.data.totalUsers) &&
    res.data.contentByType?.every((row) => typeof row._id === "string" && Number.isInteger(row.count)) &&
    res.data.recentUsers?.every((user) => user._id && user.password === undefined) &&
    res.data.recentContent?.every((item) => item._id && item.createdBy?._id),
    res.data);

  // Delete
  console.log("delete");
  res = await call("DELETE", `/content/${sessionId}`, { token: adminToken });
  check("admin deletes content", res.status === 200, res.data);
  res = await call("GET", `/content/${sessionId}`, { token: learnerToken });
  check("deleted content -> 404", res.status === 404, res.data);
  res = await call("GET", `/certificate/verify/${certificateId}`);
  check("certificate stays verifiable after content delete", res.status === 200 && res.data.valid === true && res.data.content === undefined, res.data);
  res = await call("GET", `/discussions/${sessionId}`, { token: learnerToken });
  check("discussions removed with content", res.status === 200 && res.data.length === 0, res.data);
  res = await call("DELETE", `/content/${sessionId}`, { token: adminToken });
  check("deleting again -> 404", res.status === 404, res.data);
};

const cleanUp = async () => {
  const users = await prisma.user.findMany({
    where: { email: { in: [learner.email, admin.email] } },
    select: { id: true }
  });
  const userIds = users.map((user) => user.id);

  await prisma.certificate.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.content.deleteMany({ where: { createdById: { in: userIds } } });
  await prisma.discussion.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.progress.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
};

try {
  await run();
} catch (error) {
  failures.push(`unexpected error: ${error.message}`);
  console.error(error);
} finally {
  await cleanUp().catch((error) => console.error("Clean-up failed:", error.message));
  await prisma.$disconnect();
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log(`Failed: ${failures.join("; ")}`);
  process.exitCode = 1;
}
