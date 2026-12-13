import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "./server.js";

const servers = [];
after(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  })));
});

async function createTestApp() {
  const codes = new Map();
  const server = createServer({
    nodeEnv: "development",
    databasePath: ":memory:",
    encryptionKey: Buffer.alloc(32, 7).toString("base64"),
    appSecret: "test-application-secret-that-is-long-enough",
    devOtp: true,
    onDevOtp: ({ challengeId, code }) => codes.set(challengeId, code),
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { baseUrl: `http://127.0.0.1:${address.port}`, codes };
}

async function post(baseUrl, path, body, cookie) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() };
}

test("registration activates a member after email verification and phone sign-in works", async () => {
  const { baseUrl, codes } = await createTestApp();
  const registration = await post(baseUrl, "/api/members/register", {
    name: "Test Member",
    email: "member@example.test",
    phone: "0700000000",
    nationalId: "12345678",
    constituency: "Igembe South",
    ward: "Maua",
    consent: "on",
  });

  assert.equal(registration.response.status, 201);
  assert.match(registration.body.challengeId, /^[0-9a-f-]{36}$/);

  const invalidCode = await post(baseUrl, "/api/auth/verify-code", {
    challengeId: registration.body.challengeId,
    code: "000000",
  });
  assert.equal(invalidCode.response.status, 401);

  const activation = await post(baseUrl, "/api/auth/verify-code", {
    challengeId: registration.body.challengeId,
    code: codes.get(registration.body.challengeId),
  });
  assert.equal(activation.response.status, 200);
  assert.equal(activation.body.member.status, "active");
  assert.match(activation.body.member.memberNumber, /^WF-\d{4}-[A-F0-9]{16}$/);
  assert.equal(Object.hasOwn(activation.body.member, "nationalId"), false);
  assert.equal(Object.hasOwn(activation.body.member, "email"), false);
  assert.equal(Object.hasOwn(activation.body.member, "phone"), false);

  const reusedCode = await post(baseUrl, "/api/auth/verify-code", {
    challengeId: registration.body.challengeId,
    code: codes.get(registration.body.challengeId),
  });
  assert.equal(reusedCode.response.status, 401);

  const cookie = activation.response.headers.get("set-cookie").split(";")[0];
  const profile = await fetch(`${baseUrl}/api/members/me`, { headers: { Cookie: cookie } });
  assert.equal(profile.status, 200);
  assert.equal((await profile.json()).member.name, "Test Member");

  const verificationPage = await fetch(`${baseUrl}${activation.body.member.verificationPath}`);
  assert.equal(verificationPage.status, 200);
  assert.match(await verificationPage.text(), /verify\.js/);
  const verificationUrl = new URL(activation.body.member.verificationPath, baseUrl);
  const verification = await fetch(
    `${baseUrl}/api/members/verify/${verificationUrl.searchParams.get("token")}`
  );
  const verifiedMember = await verification.json();
  assert.equal(verifiedMember.valid, true);
  assert.equal(verifiedMember.memberNumber, activation.body.member.memberNumber);
  assert.equal(Object.hasOwn(verifiedMember, "phone"), false);

  const signOut = await post(baseUrl, "/api/auth/sign-out", {}, cookie);
  assert.equal(signOut.response.status, 200);
  const login = await post(baseUrl, "/api/auth/request-code", {
    name: "Test Member",
    identifier: "0700000000",
  });
  assert.equal(login.response.status, 202);
  const loginResult = await post(baseUrl, "/api/auth/verify-code", {
    challengeId: login.body.challengeId,
    code: codes.get(login.body.challengeId),
  });
  assert.equal(loginResult.response.status, 200);
  assert.equal(loginResult.body.member.memberNumber, activation.body.member.memberNumber);
});

test("registration rejects invalid ward combinations and duplicate identity records", async () => {
  const { baseUrl } = await createTestApp();
  const details = {
    name: "Test Member",
    email: "member@example.test",
    phone: "+254700000000",
    nationalId: "12345678",
    constituency: "Buuri",
    ward: "Maua",
    consent: "on",
  };
  const invalidLocation = await post(baseUrl, "/api/members/register", details);
  assert.equal(invalidLocation.response.status, 400);

  const first = await post(baseUrl, "/api/members/register", { ...details, ward: "Kisima" });
  assert.equal(first.response.status, 201);
  const duplicate = await post(baseUrl, "/api/members/register", { ...details, ward: "Kisima", name: "Another Member", email: "another@example.test", phone: "0711111111" });
  assert.equal(duplicate.response.status, 409);
});

test("production refuses development OTP and non-HTTPS origins", () => {
  assert.throws(() => createServer({
    databasePath: ":memory:",
    encryptionKey: Buffer.alloc(32, 1).toString("base64"),
    appSecret: "test-application-secret-that-is-long-enough",
    nodeEnv: "production",
    devOtp: true,
    appOrigin: "http://example.test",
    mail: {},
  }), /DEV_OTP requires NODE_ENV=development and a loopback host/);
});
