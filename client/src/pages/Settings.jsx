import { useState } from 'react';
import { FaWhatsapp } from 'react-icons/fa';
import { FiCheckCircle, FiCircle, FiSend, FiCopy, FiExternalLink, FiCpu, FiPhone, FiClock, FiAlertTriangle, FiXCircle } from 'react-icons/fi';
import { api } from '../lib/api.js';
import { useAsync } from '../lib/useAsync.js';
import { fmtDT } from '../lib/format.js';
import { Badge, Card, EmptyState, ErrorBanner, Field, PageHeader, Spinner, useToast } from '../components/ui.jsx';

const STATUS_TONE = { sent: 'info', delivered: 'success', read: 'success', failed: 'danger', waiting_reply: 'warning', queued: 'neutral' };
const STATUS_LABEL = { sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Failed', waiting_reply: 'Waiting for reply', queued: 'Sending' };

function Step({ done, title, children }) {
  return (
    <li className={`setup-step ${done ? 'done' : ''}`}>
      <span className="setup-step-icon">{done ? <FiCheckCircle /> : <FiCircle />}</span>
      <div><div className="setup-step-title">{title}</div><div className="setup-step-body">{children}</div></div>
    </li>
  );
}

export default function Settings() {
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => Promise.all([api.get('/settings/whatsapp'), api.get('/engineers?status=active'), api.get('/settings/integrations').catch(() => null)]), []);
  const [engineerId, setEngineerId] = useState('');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState(null);

  if (loading && !data) return <Spinner label="Loading settings…" />;
  const [wa, engineers, integ] = data || [null, [], null];
  const origin = wa?.simulated || !/^https?:/.test(window.location.origin) ? 'https://your-domain.com' : window.location.origin;
  const webhookUrl = `${origin}${wa?.webhookPath || '/api/webhooks/whatsapp'}`;
  const withPhone = engineers.filter((e) => e.phone);
  const copy = (t) => navigator.clipboard?.writeText(t).then(() => toast('Copied')).catch(() => toast('Copy is not available here', { type: 'info' }));

  const sendTest = async () => {
    setTesting(true); setResult(null);
    try {
      const r = await api.post('/settings/whatsapp/test', { engineerId: engineerId || withPhone[0]?._id });
      setResult(r);
      reload({ silent: true });
    } catch (e) { setResult({ status: 'failed', error: e.message }); } finally { setTesting(false); }
  };

  return (
    <>
      <PageHeader title="Settings" subtitle="External services used by the AI assistant. Keys are kept in server/.env and never sent to the browser." />
      <ErrorBanner error={error} onRetry={reload} />
      {integ && <Integrations integ={integ} copy={copy} />}
      {wa && (
        <>
          <Card title={<span className="title-with-icon"><FaWhatsapp className="wa-green" /> WhatsApp</span>}
            actions={wa.simulated ? <Badge label="Demo simulator" tone="warning" /> : wa.enabled ? <Badge value="on_track" label="Connected" /> : <Badge value="inactive" label="Not set up" />}>
            {wa.simulated && <div className="alert alert-info settings-demo-note"><FaWhatsapp /><span>In this demo no real WhatsApp is sent. Messages go to the phone simulator (bottom bar → Engineer's WhatsApp). On your own server, follow the steps below to send real messages.</span></div>}
            <div className="grid-2 settings-grid">
              <ol className="setup-steps">
                <Step done={wa.configured.token && wa.configured.phoneNumberId} title="1. Create the WhatsApp app in Meta">
                  In <a href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">Meta for Developers <FiExternalLink /></a> create an app (type <em>Business</em>), add <strong>WhatsApp</strong>, and open <em>WhatsApp → API Setup</em>. Copy the <strong>temporary access token</strong> and the <strong>Phone number ID</strong> into <code>server/.env</code> as <code>WHATSAPP_TOKEN</code> and <code>WHATSAPP_PHONE_NUMBER_ID</code>, then restart the server.
                </Step>
                <Step done={false} title="2. Allow your phone to receive test messages">
                  On the same API Setup page, under <em>To</em>, add each engineer's number (yours too) and enter the code WhatsApp sends. The free Meta test number can message up to 5 verified numbers.
                </Step>
                <Step done={wa.configured.verifyToken && !!wa.lastInbound} title="3. Receive replies (webhook)">
                  Set <code>WHATSAPP_VERIFY_TOKEN</code> (any secret word) and <code>WHATSAPP_APP_SECRET</code> (App settings → Basic). In <em>WhatsApp → Configuration</em> set the callback URL below, use the same verify token, and subscribe to <strong>messages</strong>. The URL must be public (deploy the app, or use a tunnel such as ngrok while testing).
                  <div className="copy-row"><code>{webhookUrl}</code><button className="btn btn-secondary btn-sm" onClick={() => copy(webhookUrl)}><FiCopy /> Copy</button></div>
                  {wa.lastInbound && <div className="success-text small">Last reply received from {wa.lastInbound.name}, {fmtDT(wa.lastInbound.whatsappLastInboundAt)}</div>}
                </Step>
                <Step done={wa.template !== 'hello_world' && wa.templateParams.includes('text')} title="4. First message of the day: template">
                  WhatsApp lets a business send normal messages only within 24 hours of the engineer's last reply. Before that, an approved template is sent. With the default <code>hello_world</code> template, your message is delivered as soon as the engineer replies. For production, create a <em>Utility</em> template such as: “Hello {'{{1}}'}, you have a new update on Site: {'{{2}}'}. Reply to this message to respond.” Then set <code>WHATSAPP_TEMPLATE</code>, <code>WHATSAPP_TEMPLATE_LANG</code> and <code>WHATSAPP_TEMPLATE_PARAMS=name,text</code>.
                  <div className="muted small">Now: template <code>{wa.template}</code> ({wa.templateLang}){wa.templateParams.length ? `, variables: ${wa.templateParams.join(', ')}` : ', no variables'} · default country code +{wa.countryCode}</div>
                </Step>
              </ol>

              <div className="test-box">
                <h3>Send a test message</h3>
                <p className="muted small">Pick an engineer with a phone number. Put your own number on an engineer to try it yourself.</p>
                {withPhone.length === 0 ? <p className="muted">No active engineer has a phone number yet.</p> : (
                  <>
                    <Field label="Engineer">
                      <select value={engineerId || withPhone[0]._id} onChange={(e) => setEngineerId(e.target.value)}>
                        {withPhone.map((e) => <option key={e._id} value={e._id}>{e.name} · {e.phone}</option>)}
                      </select>
                    </Field>
                    <button className="btn btn-primary" onClick={sendTest} disabled={testing || !wa.enabled}><FiSend /> {testing ? 'Sending…' : 'Send test message'}</button>
                    {!wa.enabled && <p className="muted small">Complete step 1 first.</p>}
                  </>
                )}
                {result && (
                  <div className={`alert ${result.status === 'failed' || result.status === 'skipped' ? 'alert-danger' : result.status === 'waiting_reply' ? 'alert-warning' : 'alert-success'}`}>
                    <div>
                      {result.status === 'sent' && 'Sent. Check the WhatsApp on that phone.'}
                      {result.status === 'waiting_reply' && 'Template sent. The test text arrives after the engineer replies on WhatsApp (24-hour rule).'}
                      {(result.status === 'failed' || result.status === 'skipped') && <><strong>Not sent.</strong> {result.error}</>}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </Card>

          <Card title="Recent WhatsApp messages" padded={false}>
            {wa.recent.length === 0 ? <EmptyState icon={FaWhatsapp} title="Nothing sent yet" /> : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>When</th><th>To</th><th>Type</th><th>Message</th><th>Status</th></tr></thead>
                  <tbody>
                    {wa.recent.map((n) => (
                      <tr key={n._id}>
                        <td className="nowrap">{fmtDT(n.createdAt)}</td>
                        <td>{n.user?.name || '—'}<div className="cell-sub">+{n.to}</div></td>
                        <td className="cap">{String(n.kind).replace('_', ' ')}</td>
                        <td><span className="clamp-2">{n.text}</span>{n.error && <div className="cell-sub danger-text">{n.error}</div>}</td>
                        <td><Badge label={STATUS_LABEL[n.status] || n.status} tone={STATUS_TONE[n.status] || 'neutral'} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

function ServiceTile({ icon: Icon, title, on, children, optional }) {
  return (
    <div className={`service-tile ${on ? 'on' : ''}`}>
      <div className="service-head"><Icon /><strong>{title}</strong>{on ? <Badge value="on_track" label="Connected" /> : <Badge value="inactive" label={optional ? 'Optional · off' : 'Not set up'} />}</div>
      <div className="service-body">{children}</div>
    </div>
  );
}

function Integrations({ integ, copy }) {
  const v = integ.voice;
  return (
    <Card title="Services" actions={integ.demo && <Badge label="Demo: simulators" tone="warning" />}>
      {integ.demo && <p className="muted small settings-demo-line">In this demo the phone call and WhatsApp services are simulated in the browser (same server code and webhooks). On your server they use the credentials below.</p>}
      <div className="service-grid">
        <ServiceTile icon={FiCpu} title={`AI answer understanding${integ.llm.enabled ? ` · ${integ.llm.label}` : ''}`} on={integ.llm.enabled} optional>
          <AiStatus llm={integ.llm} />
        </ServiceTile>
        <ServiceTile icon={FiPhone} title="Phone calls (Twilio Voice)" on={v.enabled} optional>
          <VoiceStatus v={v} copy={copy} />
        </ServiceTile>
        <ServiceTile icon={FaWhatsapp} title="WhatsApp (Meta Cloud API)" on={integ.whatsapp.enabled} optional>
          {integ.whatsapp.enabled ? 'Questions and messages can be sent to engineers on WhatsApp.' : 'Set up below to send questions to engineers on WhatsApp.'}
        </ServiceTile>
        <ServiceTile icon={FiClock} title="Daily automatic rounds" on={integ.scheduler.enabled}>
          {integ.scheduler.enabled ? <>Checks every minute for projects with automation on (time zone <code>{integ.scheduler.timezone}</code>). Turn it on per project in the project page.</> : <>Disabled with <code>SCHEDULER_ENABLED=false</code>.</>}
        </ServiceTile>
      </div>
    </Card>
  );
}

const CHECK_ICON = { ok: FiCheckCircle, warn: FiAlertTriangle, fail: FiXCircle };

/** Twilio phone calls: what is set up, how to set it up, and a check of every requirement of a real call. */
function VoiceStatus({ v, copy }) {
  const [checks, setChecks] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { setChecks((await api.post('/settings/voice-check')).checks); } catch (e) { setChecks([{ status: 'fail', title: 'Check could not run', detail: e.message }]); } finally { setBusy(false); }
  };
  const missing = ['accountSid', 'authToken', 'fromNumber', 'publicBaseUrl'].filter((k) => !v.configured[k])
    .map((k) => ({ accountSid: 'TWILIO_ACCOUNT_SID', authToken: 'TWILIO_AUTH_TOKEN', fromNumber: 'TWILIO_FROM_NUMBER', publicBaseUrl: 'PUBLIC_BASE_URL' }[k]));
  return (
    <>
      {v.enabled ? <>Calling from <code>{v.fromNumber}</code>, voice <code>{v.voiceName}</code>. Webhooks: <code>{v.webhookBase}</code></> : (
        <>Not set up: {missing.map((x, i) => <span key={x}>{i ? ', ' : ''}<code>{x}</code></span>)} {missing.length === 1 ? 'is' : 'are'} empty.
          <button className="link small" onClick={() => copy('TWILIO_ACCOUNT_SID=\nTWILIO_AUTH_TOKEN=\nTWILIO_FROM_NUMBER=\nPUBLIC_BASE_URL=https://')}> <FiCopy /> Copy .env lines</button></>
      )}
      <ol className="ai-steps">
        <li>From <strong>console.twilio.com</strong> copy the Account SID, Auth Token and your Twilio phone number (+1…) into <code>server/.env</code>.</li>
        <li>Run <code>ngrok http 5000</code> and put the https address it shows into <code>PUBLIC_BASE_URL</code>. Restart the server. A free ngrok address changes each time ngrok starts.</li>
        <li>Twilio console → Voice → Settings → <strong>Geo permissions</strong> → tick <strong>India</strong> → Save.</li>
        <li>Trial account: add each engineer's number under Phone Numbers → <strong>Verified Caller IDs</strong>. On the call the engineer presses any key after Twilio's trial message.</li>
      </ol>
      <div className="ai-test">
        <button className="btn btn-secondary btn-sm" onClick={run} disabled={busy}>{busy ? 'Checking…' : 'Check phone call setup'}</button>
        <span className="muted small">Checks everything a call needs. No call is made.</span>
      </div>
      {checks && (
        <ul className="voice-checks">
          {checks.map((c) => {
            const Icon = CHECK_ICON[c.status] || FiCircle;
            return (
              <li key={c.title} className={`voice-check ${c.status}`}>
                <Icon className="voice-check-icon" />
                <div><strong>{c.title}</strong>{c.detail && <> — {c.detail}</>}{c.fix && <div className="voice-check-fix">What to do: {c.fix}</div>}</div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function AiStatus({ llm }) {
  const [test, setTest] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { setTest(await api.post('/settings/llm-test')); } catch (e) { setTest({ ok: false, error: e.message }); } finally { setBusy(false); }
  };
  return (
    <>
      <div className={`ai-state ${llm.enabled && llm.review ? 'on' : 'off'}`}>
        {llm.enabled && llm.review
          ? <><strong>AI thinking is ON</strong> · {llm.label}, model <code>{llm.model}</code></>
          : llm.enabled ? <><strong>AI thinking is OFF</strong> (<code>AI_REVIEW=off</code>) · {llm.label} only reads answers</>
            : <><strong>AI thinking is OFF</strong> · no AI key found on the server</>}
      </div>
      {llm.enabled ? (
        <>
          {llm.review
            ? <>The questions stay the same. <strong>Every answer is thought through before anything is noted down</strong>: does it answer the question, and does it make sense against the record? Nonsense, a greeting or talk about something else is not saved — the engineer is asked again (twice at most, then the item is "Not reported"). A contradiction or an implausible figure gets a "please confirm / why?" question. The AI never sets a figure itself; under each answer in a conversation you can see what it understood. Hindi and Hinglish answers are also converted into validated data.</>
            : <>Free-form, Hindi and Hinglish answers are converted into validated data. The thinking step on each answer is off (<code>AI_REVIEW=off</code>); only the rule checks run.</>}
        </>
      ) : (
        <>
          The built-in rules still refuse obvious nonsense ("hmm", "asdf", "hello", "kuch bhi", "ok" as a reason) and question figures that do not fit (big jumps, piles with no rig, work with no workers, manpower halved). For the AI to think through every answer:
          <ol className="ai-steps">
            <li>Put <code>GEMINI_API_KEY=…</code> (key from Google AI Studio) or <code>GROQ_API_KEY=gsk_…</code> (console.groq.com) — or <code>ANTHROPIC_API_KEY</code> / <code>PERPLEXITY_API_KEY</code> — in the file <code>server/.env</code> (the same folder as <code>server/package.json</code>, not the project root).</li>
            <li>Stop the server and start it again (<code>npm run dev</code>) — the key is read only at start.</li>
            <li>Reload this page: it should say "AI thinking is ON". Then press "Test AI connection".</li>
          </ol>
        </>
      )}
      {llm.lastError && !test && <div className="small danger-text ai-error">Last error ({fmtDT(llm.lastError.at)}): {llm.lastError.message}</div>}
      {llm.enabled && (
        <div className="ai-test">
          <button className="btn btn-secondary btn-sm" onClick={run} disabled={busy}>{busy ? 'Testing…' : 'Test AI connection'}</button>
          {test && (test.ok
            ? <span className="small success-text">Working: {test.provider} ({test.model}) understood the test answer{test.thinking ? ' and refused a nonsense answer' : ''} in {(test.ms / 1000).toFixed(1)} s.</span>
            : <span className="small danger-text">Not working: {test.error}</span>)}
        </div>
      )}
    </>
  );
}
