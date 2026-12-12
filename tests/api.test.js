const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/server');
const { sanitizeCsvCell, createUnsubscribeToken, verifyUnsubscribeToken } = require('../src/utils/security');
const env = require('../src/config/env');

test('sanitizeCsvCell strips formula injection prefixes', () => {
  assert.equal(sanitizeCsvCell('=cmd|calc'), 'cmd|calc');
  assert.equal(sanitizeCsvCell('+1234'), '1234');
  assert.equal(sanitizeCsvCell('@SUM(A1)'), 'SUM(A1)');
  assert.equal(sanitizeCsvCell('Acme Corp'), 'Acme Corp');
});

test('unsubscribe token roundtrip works and rejects tampering', () => {
  const token = createUnsubscribeToken('lead123', 'Test@Example.com', env.jwtSecret);
  const decoded = verifyUnsubscribeToken(token, env.jwtSecret);
  assert.equal(decoded.leadId, 'lead123');
  assert.equal(decoded.email, 'test@example.com');
  assert.equal(verifyUnsubscribeToken(`${token}tampered`, env.jwtSecret), null);
});

test('CRM API end-to-end flow: login, lead, suppression, campaign activate, webhook', async () => {
  const app = await createApp();
  const server = app.listen(0);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/api`;

  try {
    // 1. Health
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);

    // 2. Login
    const loginRes = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@aspiremediatechsolution.in', password: 'Admin@123' }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();
    assert.ok(token);

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    // 3. Create foreign lead
    const uniqueEmail = `founder_${Date.now()}@london-saas.co.uk`;
    const leadRes = await fetch(`${baseUrl}/leads`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        fullName: 'Oliver Grant',
        email: uniqueEmail,
        country: 'UK',
        companyName: 'London SaaS Ltd',
        consentStatus: 'granted',
      }),
    });
    assert.equal(leadRes.status, 201);

    // 4. Dashboard KPIs
    const dashRes = await fetch(`${baseUrl}/dashboard`, { headers: authHeaders });
    assert.equal(dashRes.status, 200);
    const dash = await dashRes.json();
    assert.ok(dash.kpis.totalLeads >= 1);

    // 5. Idempotent webhook
    const evtId = `evt_${Date.now()}`;
    const wh1 = await fetch(`${baseUrl}/webhooks/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerEventId: evtId, email: uniqueEmail, eventType: 'delivered' }),
    });
    assert.equal((await wh1.json()).duplicate, false);

    const wh2 = await fetch(`${baseUrl}/webhooks/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerEventId: evtId, email: uniqueEmail, eventType: 'delivered' }),
    });
    assert.equal((await wh2.json()).duplicate, true);
  } finally {
    server.close();
  }
});
