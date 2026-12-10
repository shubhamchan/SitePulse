import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { FiArrowLeft, FiMic, FiSquare, FiSend, FiVolume2, FiVolumeX, FiDownload, FiAlertTriangle, FiCpu, FiPhone, FiRefreshCw, FiHeadphones, FiX, FiRotateCcw } from 'react-icons/fi';
import { voiceSupport, ensureMic, voiceError, speak as speakText, stopSpeaking, listen } from '../lib/voice.js';
import { api, downloadReport } from '../lib/api.js';
import { num, CATEGORY_LABEL } from '../lib/progress.js';
import { useAuth } from '../lib/auth.jsx';
import { useAsync } from '../lib/useAsync.js';
import { useRealtime } from '../lib/realtime.js';
import { fmtTime, fmtDT, fmtShort, cap, aboutActivities } from '../lib/format.js';
import { Avatar, Badge, ConfirmDialog, ErrorBanner, Spinner, useToast } from '../components/ui.jsx';
import { FaWhatsapp } from 'react-icons/fa';

const VOICE = voiceSupport();
const VOICE_LABEL = { speaking: 'AI is speaking…', listening: 'Listening — speak your answer now', thinking: 'Saving your answer…', paused: 'Waiting for you' };
const QUICK = ['Yes', 'No', 'No issue', 'Not sure'];
const isIso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v);
const LANGS = [{ value: 'en-IN', label: 'English' }, { value: 'hi-IN', label: 'हिन्दी' }];
const LANG_KEY = 'site.voiceLang';
const readLang = () => { try { return localStorage.getItem(LANG_KEY); } catch { return null; } };

export default function CallPage() {
  const { id } = useParams();
  const { user, isAdmin } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { data: conv, error, loading, reload, setData } = useAsync(() => api.get(`/conversations/${id}`), [id]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);
  const lastSendError = useRef('');
  const [speak, setSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceMode, setVoiceMode] = useState(false);
  const [voiceState, setVoiceState] = useState('idle'); // speaking | listening | thinking | paused
  const [voiceErr, setVoiceErr] = useState(null);
  const voiceOn = useRef(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [lang, setLang] = useState(readLang);
  const [regenerating, setRegenerating] = useState(false);
  const voiceLang = lang || (conv?.language === 'hindi' ? 'hi-IN' : 'en-IN');
  const chooseLang = (v) => { setLang(v); try { localStorage.setItem(LANG_KEY, v); } catch { /* ignore */ } };
  const endRef = useRef(null);
  const recRef = useRef(null);
  const inputRef = useRef(null);

  useRealtime('call:update', (p) => { if (String(p.conversationId) === String(id) && !sending) reload({ silent: true }); });
  useRealtime('report:ready', (p) => { if (String(p.conversationId) === String(id)) reload({ silent: true }); });
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [conv?.messages?.length, sending]);

  const lastAiText = () => [...(conv?.messages || [])].reverse().find((m) => m.role === 'ai')?.text || '';

  /** Sends one answer. Returns the server's reply ({ message, done }) or null on error. */
  const voiceDraft = useRef(null); // what the microphone heard last ({ text, alternatives, confidence })
  const send = async (answer = text, spokenAs = null) => {
    const a = answer.trim();
    if (!a || sending) return null;
    setSending(true);
    setSendError(null);
    setText('');
    setData((c) => ({ ...c, messages: [...c.messages, { role: 'engineer', text: a, at: new Date().toISOString(), pending: true }] }));
    try {
      // a spoken answer (unchanged) goes with the recogniser's other guesses, so a misheard number can be put right
      const heard = spokenAs || (voiceDraft.current && voiceDraft.current.text === a ? voiceDraft.current : null);
      voiceDraft.current = null;
      const res = await api.post(`/conversations/${id}/reply`, heard ? { text: a, via: 'voice', alternatives: heard.alternatives || [], confidence: heard.confidence ?? null } : { text: a });
      await reload({ silent: true });
      if (speak && !voiceOn.current) speakText(res.message, voiceLang);
      if (res.done && res.next?.conversationId) {
        // work first, then the site report for that work
        toast("Work update saved. Now today's site report.");
        setTimeout(() => navigate(`/calls/${res.next.conversationId}`), 1200);
      } else if (res.done) toast(isAdmin ? 'Conversation completed. The PowerPoint report is being saved.' : 'Update sent to the project office. Thank you!');
      return res;
    } catch (err) {
      lastSendError.current = err.message || '';
      setSendError(err);
      setText(a);
      await reload({ silent: true });
      return null;
    } finally {
      setSending(false);
      if (!voiceOn.current) inputRef.current?.focus();
    }
  };

  // ---------- hands-free voice conversation: AI speaks → engineer answers → AI speaks the next question ----------
  const [voiceHint, setVoiceHint] = useState(null);
  const turnRef = useRef(0);
  const stopVoice = () => {
    voiceOn.current = false;
    turnRef.current += 1;
    stopSpeaking();
    recRef.current?.stop();
    setVoiceMode(false);
    setVoiceState('idle');
    setVoiceHint(null);
  };

  /** One loop per start/resume; a newer loop (turn) makes older ones stop quietly. */
  const listenTurn = async () => {
    const turn = ++turnRef.current;
    const live = () => voiceOn.current && turn === turnRef.current;
    while (live()) {
      setVoiceState('listening');
      setVoiceHint(null);
      setText('');
      const l = listen({ lang: voiceLang, onInterim: setText });
      recRef.current = l;
      // eslint-disable-next-line no-await-in-loop
      const r = await l.promise;
      if (!live()) return;
      if (r.text) {
        setVoiceState('thinking');
        // eslint-disable-next-line no-await-in-loop
        const res = await send(r.text, r);
        if (!live()) return;
        if (!res) { setVoiceState('paused'); setVoiceHint(`Your answer was not sent${lastSendError.current ? `: ${lastSendError.current}` : ''}. Tap "Speak" to try again, or type it.`); return; }
        setVoiceState('speaking');
        // eslint-disable-next-line no-await-in-loop
        await speakText(res.message, voiceLang);
        if (res.done) { stopVoice(); return; }
        continue;
      }
      setVoiceState('paused');
      if (r.error === 'no-speech' || r.error === 'aborted') { setVoiceHint('Waiting for your answer. Tap "Speak" when you are ready, or type it below.'); return; }
      setVoiceErr(voiceError(r.error));
      return;
    }
  };

  const startVoice = async () => {
    setVoiceErr(null);
    const mic = await ensureMic();
    if (!mic.ok) { setVoiceErr(voiceError(mic.code)); return; }
    voiceOn.current = true;
    setVoiceMode(true);
    const turn = ++turnRef.current;
    setVoiceState('speaking');
    await speakText(lastAiText(), voiceLang);
    if (voiceOn.current && turn === turnRef.current) listenTurn();
  };
  const repeatQuestion = async () => {
    const turn = ++turnRef.current; // stops the running loop
    recRef.current?.stop();
    setVoiceErr(null);
    voiceOn.current = true;
    setVoiceState('speaking');
    await speakText(lastAiText(), voiceLang);
    if (voiceOn.current && turn === turnRef.current) listenTurn();
  };
  const resumeListening = () => { setVoiceErr(null); voiceOn.current = true; listenTurn(); };
  useEffect(() => () => { voiceOn.current = false; turnRef.current += 1; stopSpeaking(); recRef.current?.stop(); }, []);

  // single answer by microphone (no hands-free loop)
  const toggleMic = async () => {
    if (listening) { recRef.current?.stop(); return; }
    setVoiceErr(null);
    const mic = await ensureMic();
    if (!mic.ok) { setVoiceErr(voiceError(mic.code)); return; }
    setListening(true);
    const l = listen({ lang: voiceLang, onInterim: setText });
    recRef.current = l;
    const r = await l.promise;
    setListening(false);
    if (r.text) voiceDraft.current = { text: r.text.trim(), alternatives: r.alternatives || [], confidence: r.confidence ?? null };
    if (r.error && r.error !== 'aborted') setVoiceErr(r.error === 'no-speech' ? 'No speech was heard. Tap the microphone and speak, or type the answer.' : voiceError(r.error));
  };

  const groups = useMemo(() => {
    const out = {};
    (conv?.records || []).filter((r) => !(r.field === 'check' && r.value === 'no issue reported') && r.field !== 'engineer_confirmation')
      .forEach((r) => { (out[r.category] = out[r.category] || []).push(r); });
    return out;
  }, [conv]);

  const regenerate = async () => {
    setRegenerating(true);
    try { const r = await api.post(`/reports/${id}/regenerate`); toast(`Report regenerated (version ${r.version})`); await reload({ silent: true }); } catch (e) { toast(e.message, { type: 'error' }); } finally { setRegenerating(false); }
  };

  if (loading && !conv) return <Spinner label="Opening call…" />;
  if (error && !conv) return <ErrorBanner error={error} onRetry={reload} />;
  if (!conv) return null;

  const active = conv.status === 'active';
  const engineerName = conv.engineer?.name || 'Engineer';
  const p = conv.progress;
  const ck = conv.checklist; // daily building checklist
  const pct = ck ? Math.round((ck.done.length / Math.max(ck.sections.length, 1)) * 100) : p ? (p.mode === 'agenda' ? Math.round(((p.step - 1) / Math.max(p.total, 1)) * 100) : 100) : 100;
  const onBehalf = isAdmin && String(conv.engineer?._id) !== String(user._id);
  const about = aboutActivities((conv.activities || []).length ? conv.activities : (conv.progressUpdates || []).map((u) => ({ activity: u.activityName })));
  const title = conv.scope === 'building' ? `Daily site report${conv.building ? ` · ${conv.building}` : ''}${conv.reportDate ? ` · ${new Date(`${conv.reportDate}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}` : ''}` : conv.initiator === 'engineer' && !isAdmin ? 'My site update' : conv.scope === 'engineer' ? `AI update · ${about.short || 'assigned activities'}` : `Site call · ${conv.building}, ${conv.floor}`;
  const voiceCall = conv.channel === 'voice';
  const openUpdate = conv.phase === 'open_update'; // engineer describing the day in their own words

  return (
    <>
      <Link to="/calls" className="back-link"><FiArrowLeft /> Conversations</Link>
      <div className="call-layout">
        <section className="call-panel">
          <header className="call-head">
            <div className="call-head-main">
              <Avatar name={engineerName} size={40} />
              <div>
                <h1 className="call-title" title={conv.scope === 'engineer' ? about.full : undefined}>{title}</h1>
                <div className="muted small">{conv.project?.name} · {engineerName}</div>
              </div>
            </div>
            <div className="call-head-actions">
              {conv.ai && (
                <span className={`ai-chip ${conv.ai.thinking ? 'on' : 'off'}`} title={conv.ai.thinking ? `Every answer is checked by ${conv.ai.provider} before it is noted down` : 'No AI key on the server: answers are checked by the built-in rules only (see Settings)'}>
                  <FiCpu /> {conv.ai.thinking ? `AI checks answers · ${String(conv.ai.provider || '').replace(/\s*\(.*\)$/, '')}` : 'Rule checks only'}
                </span>
              )}
              {conv.channel === 'whatsapp' && <span className="wa-chip"><FaWhatsapp /> On WhatsApp</span>}
              {voiceCall && <span className="wa-chip phone-chip"><FiPhone /> Phone call{conv.voice?.durationSec ? ` · ${conv.voice.durationSec < 60 ? `${conv.voice.durationSec}s` : `${Math.floor(conv.voice.durationSec / 60)}m ${conv.voice.durationSec % 60}s`}` : ''}</span>}
              {active && conv.communicationStatus && conv.communicationStatus !== 'in_progress' ? <Badge value={conv.communicationStatus} /> : <Badge value={conv.status} />}
              {active && (VOICE.listen || VOICE.speak) && !voiceCall && (
                <select className="select-compact" value={voiceLang} onChange={(e) => chooseLang(e.target.value)} aria-label="Voice language" title="Language for speaking and listening">
                  {LANGS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                </select>
              )}
              {active && VOICE.speak && !voiceMode && (
                <button className={`icon-btn ${speak ? 'on' : ''}`} onClick={() => { if (speak) stopSpeaking(); setSpeak((s) => !s); }} title={speak ? 'Stop reading questions aloud' : 'Read questions aloud'} aria-label="Read questions aloud">{speak ? <FiVolume2 /> : <FiVolumeX />}</button>
              )}
            </div>
          </header>
          {active && p && (
            <div className="call-progress">
              <div className="call-progress-track"><div style={{ width: `${pct}%` }} /></div>
              <span>{ck ? (ck.current ? `${ck.current} · section ${Math.min(ck.done.length + 1, ck.sections.length)} of ${ck.sections.length}` : p?.mode === 'pick' ? 'Choosing the building' : 'Your update') : p.mode === 'agenda' ? `Topic ${p.step} of ${p.total}` : 'Final confirmation'}</span>
            </div>
          )}

          <div className="thread" aria-live="polite">
            {conv.messages.map((m, i) => (
              <div key={i} className={`bubble-row ${m.role === 'ai' ? 'them' : 'me'}`}>
                {m.role === 'ai' && <span className="bot-avatar"><FiCpu /></span>}
                <div className="bubble-col">
                  <div className={`bubble ${m.pending ? 'pending' : ''}`}>{m.text}</div>
                  {m.role === 'engineer' && m.normalized && <div className="check-note heard">Understood as: {m.normalized}</div>}
                  {m.role === 'engineer' && m.check && <CheckNote check={m.check} />}
                  {isAdmin && m.role === 'engineer' && m.important && m.note && <div className="check-note key-point" title="The chatbot marked this answer as important: it is kept in the report">Important: {m.note}</div>}
                  <div className="bubble-meta">{m.role === 'ai' ? 'Site' : engineerName}{m.via === 'whatsapp' && <span className="via-wa"> · <FaWhatsapp /> WhatsApp</span>} · {m.pending ? 'sending…' : fmtTime(m.at)}</div>
                </div>
              </div>
            ))}
            {conv.compactedAt && (
              <div className="thread-note">Only the important points of this conversation are kept{conv.routineRemoved > 0 ? ` — ${conv.routineRemoved} routine message${conv.routineRemoved === 1 ? '' : 's'} (greetings, "ok", "yes" to a read-back, questions asked again) were left out` : ''}.</div>
            )}
            {sending && <div className="bubble-row them"><span className="bot-avatar"><FiCpu /></span><div className="bubble typing"><span /><span /><span /></div></div>}
            <div ref={endRef} />
          </div>

          {sendError && <div className="composer-error"><ErrorBanner error={sendError} onRetry={() => send(text)} /></div>}
          {active ? (
            <div className="composer-wrap">
              {conv.channel === 'whatsapp' && <div className="composer-note wa-note"><FaWhatsapp /> Questions are sent to {engineerName}'s WhatsApp. Answers appear here automatically.</div>}
              {voiceCall && <div className="composer-note"><FiPhone /> Live phone call with {engineerName}{conv.engineer?.phone ? ` (${conv.engineer.phone})` : ''}. Spoken answers appear here as they are transcribed.{conv.communicationError ? ` ${conv.communicationError}` : ''}</div>}
              {onBehalf && conv.channel === 'chat' && <div className="composer-note"><FiAlertTriangle /> You are answering on behalf of {engineerName}.</div>}
              {voiceErr && (
                <div className="voice-error" role="alert"><FiAlertTriangle /><span>{voiceErr}</span><button className="icon-btn" aria-label="Dismiss" onClick={() => setVoiceErr(null)}><FiX /></button></div>
              )}
              {conv.channel === 'chat' && VOICE.listen && !voiceMode && (
                <button className="voice-cta" onClick={startVoice} disabled={sending}>
                  <span className="voice-cta-icon"><FiHeadphones /></span>
                  <span><strong>Talk to the AI by voice</strong><small>Hands-free: the AI speaks each question and listens to your answer ({voiceLang === 'hi-IN' ? 'Hindi' : 'English'})</small></span>
                </button>
              )}
              {conv.channel === 'chat' && !VOICE.listen && (
                <div className="composer-note"><FiMic /> Voice answers need Google Chrome or Microsoft Edge. In this browser, type your answers.</div>
              )}
              {voiceMode ? (
                <div className={`voice-panel ${voiceState}`}>
                  <span className="voice-orb" aria-hidden="true"><span /></span>
                  <div className="voice-main">
                    <strong>{VOICE_LABEL[voiceState] || 'Voice conversation'}</strong>
                    <span className="muted small">{voiceState === 'listening' && text ? `"${text}"` : voiceState === 'paused' ? voiceHint || 'Tap Speak to answer, or type below.' : voiceState === 'listening' ? 'Take your time. I wait while you think and stop listening when you finish speaking.' : `Language: ${voiceLang === 'hi-IN' ? 'Hindi' : 'English'} · Hinglish answers are understood too`}</span>
                  </div>
                  <div className="voice-actions">
                    {voiceState === 'paused' && <button className="btn btn-primary btn-sm" onClick={resumeListening}><FiMic /> Speak</button>}
                    {voiceState === 'listening' && <button className="btn btn-secondary btn-sm" onClick={() => recRef.current?.stop()}><FiSquare /> Done</button>}
                    <button className="btn btn-ghost btn-sm" onClick={repeatQuestion} disabled={voiceState === 'thinking'}><FiRotateCcw /> Repeat</button>
                    <button className="btn btn-secondary btn-sm" onClick={stopVoice}><FiX /> Stop voice</button>
                  </div>
                </div>
              ) : openUpdate ? (
                <div className="composer-note">Write or speak your update in your own words, for example the quantity done today for each activity and any problem. I will ask only what is missing.</div>
              ) : (
                <div className="quick-replies">
                  {QUICK.map((qr) => <button key={qr} className="chip" disabled={sending} onClick={() => send(qr)}>{qr}</button>)}
                </div>
              )}
              <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
                {VOICE.listen && !voiceMode && (
                  <button type="button" className={`icon-btn mic ${listening ? 'on' : ''}`} onClick={toggleMic} aria-label={listening ? 'Stop voice input' : 'Speak one answer'} title="Speak one answer">
                    {listening ? <FiSquare /> : <FiMic />}
                  </button>
                )}
                <input ref={inputRef} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={voiceMode ? 'You can also type here…' : openUpdate ? 'e.g. Pile installation 15 piles today, rig was under maintenance…' : 'Type or speak your answer (English, Hindi or Hinglish)…'} disabled={sending} aria-label="Your answer" />
                <button type="submit" className="btn btn-primary" disabled={sending || !text.trim()} aria-label="Send"><FiSend /></button>
              </form>
              <button className="link danger small abandon" onClick={() => setConfirmAbandon(true)}>Abandon call</button>
            </div>
          ) : conv.status === 'completed' ? (
            isAdmin ? (
              <div className="call-done">
                <div><strong>Conversation completed.</strong> <span className="muted">All answers are saved and confirmed by the engineer.</span>{conv.nextConversation && <> <Link to={`/calls/${conv.nextConversation}`}>Open the site report that followed</Link></>}</div>
                <button className="btn btn-primary" onClick={() => downloadReport(conv._id).then((n) => toast(`Downloaded ${n}`)).catch((e) => toast(e.message, { type: 'error' }))}><FiDownload /> Download PPT report</button>
              </div>
            ) : (
              <div className="call-done"><div><strong>Update sent.</strong> <span className="muted">Your answers are saved and the project office has received your update.</span></div>{conv.nextConversation && <Link className="btn btn-primary" to={`/calls/${conv.nextConversation}`}>Continue: today's site report</Link>}</div>
            )
          ) : <div className="call-done muted">This conversation was {conv.communicationStatus && conv.communicationStatus !== 'abandoned' ? `ended (${cap(conv.communicationStatus)})` : 'abandoned'}. Answers given so far are saved.</div>}
        </section>

        <aside className="records-panel">
          {isAdmin && (conv.saveErrors || []).length > 0 && (
            <div className="save-errors" role="status">
              <strong><FiAlertTriangle /> {conv.saveErrors.length === 1 ? 'One detail' : `${conv.saveErrors.length} details`} could not be saved</strong>
              <p className="small">The conversation continued normally. Check these against the transcript; the server log has the full error.</p>
              <ul>
                {conv.saveErrors.slice(-5).map((e, i) => <li key={i} className="small"><b>{e.step}</b> · {fmtTime(e.at)}{e.answer ? ` · answer "${e.answer.slice(0, 60)}"` : ''}<br /><span className="muted">{e.error}</span></li>)}
              </ul>
            </div>
          )}
          <MemoryPanel memory={conv.memory} />
          {(conv.progressUpdates || []).length > 0 && (
            <div className="extract-block">
              <h2>Extracted progress</h2>
              <p className="muted small">Validated figures saved to the activity's history.</p>
              {conv.progressUpdates.map((u) => <ExtractCard key={u._id} u={u} />)}
            </div>
          )}
          {ck && (
            <div className="extract-block checklist-block">
              <h2>Daily checklist</h2>
              <p className="muted small">Each section is read back and saved to the building's daily record once confirmed. Anything not given is saved as "Not reported".</p>
              <ul className="ck-list">
                {ck.sections.map((sec) => {
                  const nr = ck.notReported.includes(sec);
                  const done = ck.done.includes(sec);
                  return <li key={sec} className={nr ? 'ck-nr' : done ? 'ck-done' : ck.current === sec ? 'ck-cur' : ''}><span className="ck-dot" />{sec}<span className="ck-state">{nr ? 'Not reported' : done ? 'Saved' : ck.current === sec ? 'Now' : ''}</span></li>;
                })}
              </ul>
              {conv.status === 'completed' && isAdmin && <Link to="/dashboards/building" className="btn btn-secondary btn-sm">Open building dashboard</Link>}
            </div>
          )}
          {isAdmin && conv.status === 'completed' && conv.scope !== 'building' && (
            <div className="report-box">
              <span className="file-icon">PPT</span>
              <div className="report-box-main">
                <strong>{conv.reportInfo?.status === 'failed' ? 'Report generation failed' : conv.reportInfo ? 'PowerPoint report' : 'Report being prepared'}</strong>
                <div className="muted small">{conv.reportInfo ? `Version ${conv.reportInfo.version} · ${fmtDT(conv.reportInfo.generatedAt)}${conv.reportInfo.sizeBytes ? ` · ${Math.round(conv.reportInfo.sizeBytes / 1024)} KB` : ''}` : 'Generated automatically after the conversation'}</div>
              </div>
              <button className="icon-btn" title="Download" aria-label="Download report" onClick={() => downloadReport(conv._id).then((n) => toast(`Downloaded ${n}`)).catch((e) => toast(e.message, { type: 'error' }))}><FiDownload /></button>
              {isAdmin && <button className="icon-btn" title="Regenerate from the stored data" aria-label="Regenerate report" disabled={regenerating} onClick={regenerate}><FiRefreshCw className={regenerating ? 'spin' : ''} /></button>}
            </div>
          )}
          {!ck && <h2>Recorded so far</h2>}
          {!ck && <p className="muted small">Each answer is stored as soon as it is given.</p>}
          {!ck && Object.keys(groups).length === 0 && <p className="muted">Nothing recorded yet.</p>}
          {!ck && Object.entries(groups).map(([cat, rows]) => (
            <div key={cat} className="rec-group">
              <div className="rec-group-title"><span className={`cat-dot cat-${cat}`} />{cap(cat)}</div>
              {rows.map((r) => (
                <div key={r._id} className="rec">
                  <div className="rec-text">{r.summary || `${cap(r.field || '')}: ${isIso(r.value) ? new Date(r.value).toLocaleDateString('en-IN') : r.value}`}</div>
                  <div className="rec-tags">
                    <Badge value={r.confirmation} />
                    {(r.flags || []).map((f) => <Badge key={f} value={f} label={cap(f)} tone={f === 'gap' ? 'warning' : 'danger'} />)}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </aside>
      </div>
      <ConfirmDialog open={confirmAbandon} title="Abandon this call?" message="Answers given so far stay saved, but no report will be generated for this call." danger confirmLabel="Abandon call"
        onClose={() => setConfirmAbandon(false)} onConfirm={() => api.post(`/conversations/${id}/abandon`).then(() => { setConfirmAbandon(false); reload(); })} />
    </>
  );
}

function ExtractCard({ u }) {
  const qty = u.measure === 'quantity';
  const unit = qty ? u.unit || '' : '%';
  const rows = [];
  if (qty) {
    if (u.todayQuantity != null) rows.push(['Today', `${num(u.todayQuantity)} ${unit}`, u.shortfall > 0 ? 'danger' : 'success']);
    if (u.plannedTarget != null) rows.push(['Target', `${num(u.plannedTarget)} ${unit}`]);
    if (u.shortfall != null) rows.push(['Shortfall', u.shortfall > 0 ? `${num(u.shortfall)} ${unit}` : 'None', u.shortfall > 0 ? 'danger' : '']);
    if (u.cumulativeQuantity != null) rows.push(['Total done', `${num(u.cumulativeQuantity)} of ${num(u.totalQuantity)} ${unit}`]);
  } else if (u.currentPercent != null) {
    rows.push(['Progress', `${num(u.previousPercent)}% → ${num(u.currentPercent)}%`]);
  }
  if (u.delayReason) rows.push(['Reason', `${u.delayReason}${u.delayCategory && u.delayCategory !== 'other' ? ` (${CATEGORY_LABEL[u.delayCategory] || cap(u.delayCategory)})` : ''}`]);
  if (u.equipment?.name || u.equipment?.operational != null) rows.push([cap(u.equipment.name || 'Equipment'), u.equipment.operational === true ? 'Operational' : u.equipment.operational === false ? `Not operational${u.equipment.expectedDate ? `, expected ${fmtShort(u.equipment.expectedDate)}` : ''}` : '—', u.equipment.operational === false ? 'danger' : '']);
  if (u.manpower?.additionalRequired != null) rows.push(['Manpower', `${u.manpower.additionalRequired} more workers${u.manpower.expectedDate ? ` by ${fmtShort(u.manpower.expectedDate)}` : ''}`]);
  if (u.expectedRecoveryDate) rows.push(['Recovery by', fmtShort(u.expectedRecoveryDate)]);
  if (u.tomorrowTarget != null) rows.push(['Tomorrow', `${num(u.tomorrowTarget)} ${unit}`]);
  return (
    <div className="extract-card">
      <div className="extract-head"><strong>{u.activityName}</strong><Badge value={u.confirmation || 'unconfirmed'} /></div>
      {rows.length === 0 ? <div className="muted small">Waiting for the answer…</div> : (
        <dl className="extract-rows">
          {rows.map(([k, v, tone]) => <div key={k}><dt>{k}</dt><dd className={tone ? `${tone}-text` : ''}>{v}</dd></div>)}
        </dl>
      )}
      {(u.flags || []).length > 0 && <div className="rec-tags">{u.flags.map((f) => <Badge key={f} value={f} label={cap(f)} tone="warning" />)}</div>}
    </div>
  );
}

/** The chatbot's thinking on one answer: understood, not an answer (asked again), or questioned. */
const NOT_ANSWER = ['meaningless', 'unclear', 'not_answered', 'unrelated'];
function CheckNote({ check }) {
  if (check.verdict === 'new_topic') return <div className="check-note warn">New topic raised — talked through first, then back to the open question</div>;
  if (check.verdict === 'misheard_number') return <div className="check-note warn">The number may have been misheard — asked again, nothing noted</div>;
  if (NOT_ANSWER.includes(check.verdict)) {
    return <div className="check-note warn">Not an answer to the question{check.understood ? ` (${check.understood})` : ''} — asked again, nothing noted</div>;
  }
  if (check.verdict === 'ok') {
    return check.understood ? <div className="check-note ok">Understood: {check.understood}</div> : null;
  }
  return <div className="check-note warn">Did not fit{check.understood ? ` (${check.understood})` : ''} — confirmation or reason asked</div>;
}

/** What the conversation remembers: topics raised in between, and the question it will come back to. */
export function MemoryPanel({ memory }) {
  if (!memory || (!memory.topics?.length && !memory.parked?.length && !memory.now)) return null;
  const label = (t) => (t.category === 'safety' ? (t.urgent ? 'Safety incident' : 'Safety') : t.category[0].toUpperCase() + t.category.slice(1));
  return (
    <div className="memory-panel">
      <h3>Conversation memory</h3>
      {memory.now && <p className={`memory-now ${memory.now.urgent ? 'urgent' : ''}`}>Talking about now: <strong>{label(memory.now)}</strong> — {memory.now.summary}</p>}
      {memory.topics?.length > 0 && (
        <ul className="memory-topics">
          {memory.topics.map((t, i) => (
            <li key={i} className={t.urgent ? 'urgent' : ''}><span className={`pill ${t.status === 'done' ? 'pill-done' : 'pill-open'}`}>{t.status === 'done' ? 'Talked through' : 'Open'}</span> <strong>{label(t)}</strong>: {t.summary}</li>
          ))}
        </ul>
      )}
      {memory.parked?.length > 0 && memory.now && <p className="small muted">Will come back to: “{memory.parked[memory.parked.length - 1]}”</p>}
    </div>
  );
}
