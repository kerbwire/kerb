import { localize } from '../locale';
import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowUp, ArrowUpRight, Bell, ChevronLeft, History, SquarePen, Trash2, X } from 'lucide-react';
import { askSchema, questionLimit, type AIRequest } from '../../../src/ai/contract';
import { ask, AnswerError, compare, targetId, type Estimate } from './market';
import { Description, QuoteCard } from './QuoteCard';
import { useTargets } from './useTargets';
import './assistant.css';

type Exchange = NonNullable<AIRequest['previous']> & { result?: Estimate };
const examples = [
  'Let me know when $1,000 buys 3 shares of Apple onchain.',
  'What can $500 get me in Tesla on Solana?',
  'Why do prices differ across chains?',
];
const deepLink = () => typeof location !== 'undefined' && new URLSearchParams(location.search).get('ai') === '1';

export default function Assistant() {
  const [open, setOpen] = useState(deepLink);
  const [past, showPast] = useState(false);
  const [recent, setRecent] = useState<Exchange[]>([]);
  const [current, setCurrent] = useState<Exchange | null>(null);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const middle = useRef<HTMLDivElement>(null);
  const busy = useRef<AbortController | null>(null);
  const restoreDraft = useRef('');
  const targets = useTargets();
  useEffect(() => () => busy.current?.abort(), []);
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = field.scrollHeight + 'px';
  }, [draft, past, open]);
  useEffect(() => { if (middle.current) middle.current.scrollTop = 0; }, [past, current, pending]);
  const cancel = () => { busy.current?.abort(); busy.current = null; setPending(''); setError(''); };
  function choose(exchange: Exchange | null) {
    cancel();
    setCurrent(exchange);
    showPast(false);
    setDraft('');
    window.requestAnimationFrame(() => input.current?.focus());
  }
  function toggle(visible: boolean) {
    if (!visible) {
      if (pending) setDraft(restoreDraft.current);
      cancel();
      showPast(false);
    }
    setOpen(visible);
  }
  async function send(refresh?: Exchange) {
    if (busy.current) return;
    const question = refresh ? refresh.question : draft.trim();
    const previous = current ? { question: current.question, reply: current.reply } : undefined;
    if (!refresh && !askSchema.safeParse({ question, previous }).success) {
      setError('Leave out private details, recovery phrases and wallet addresses.');
      return;
    }
    const task = busy.current = new AbortController();
    restoreDraft.current = draft;
    setError('');
    setPending(question);
    setStatus(refresh ? 'Checking quotes' : 'Thinking');
    if (!refresh) setDraft('');
    try {
      const reply = refresh ? refresh.reply : await ask({ question, previous }, task.signal);
      if (task.signal.aborted) return;
      setStatus('Checking quotes');
      const result = reply.kind === 'quote' ? await compare(reply, task.signal) : undefined;
      if (task.signal.aborted) return;
      const next = { question, reply, result };
      setCurrent(next);
      setRecent(items => [next, ...items.filter(item => item !== refresh)].slice(0, 12));
    } catch (e) {
      if (task.signal.aborted) return;
      if (!refresh) setDraft(question);
      setError(e instanceof AnswerError ? e.message : 'I couldn’t verify a reply. Please try again.');
    } finally {
      if (busy.current === task) { busy.current = null; setPending(''); }
    }
  }
  function suggest(text: string) {
    setDraft(text);
    setError('');
    input.current?.focus();
  }
  const notice = targets.notice;
  const prompts = !current ? examples : current.reply.kind === 'quote'
    ? [current.reply.ticker === 'TSLA' ? 'What about Apple?' : 'What about Tesla?', 'Double my budget.'] : [];
  return <>
    <Dialog.Root open={open} onOpenChange={toggle}>
      <Dialog.Trigger className="kai-trigger">Kerb AI{targets.rules.some(r => !r.hit) && <i/>}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="kai-backdrop">
          <Dialog.Content className="kai-panel" onOpenAutoFocus={event => {
            if (!matchMedia('(pointer: coarse)').matches && input.current) {
              event.preventDefault();
              input.current.focus({ preventScroll: true });
            }
          }}>
            <div className="kai-top">
              <Dialog.Title className="kai-wordmark"><img src="/media/mascot.png" alt="" className="cat"/>Kerb AI</Dialog.Title>
              <Dialog.Description className="kai-sr">{localize("Compare tokenized shares and manage quote alerts. Questions go to Opus 5.6 via PPQ.")}</Dialog.Description>
              <div className="kai-tools">
                <button className="kai-icon" aria-label={past ? localize("Back to chat") : localize("History and alerts")} disabled={!!pending}
                  onClick={() => { showPast(!past); targets.dismiss(); }}>{past ? <ChevronLeft /> : <History />}</button>
                <button className="kai-icon" aria-label={localize("New question")} onClick={() => choose(null)}><SquarePen/></button>
                <Dialog.Close className="kai-icon" aria-label={localize("Close Kerb AI")}><X/></Dialog.Close>
              </div>
            </div>
            <div className="kai-middle" ref={middle} role="region" aria-label={localize("Kerb AI conversation")}>
              {past ? <div className="kai-secondary">
                <h2>{localize("Share alerts")}</h2>
                {targets.rules.map(rule => <div key={targetId(rule)} className="kai-recent">
                  <span><Description rule={rule}/><small>{rule.hit ? 'Reached · ' + new Date(rule.hit).toLocaleString() : localize("Watching")}</small></span>
                  <button className="kai-icon" aria-label={'Remove ' + rule.intent.ticker + ' alert'} onClick={() => targets.remove(rule)}><Trash2/></button>
                </div>)}
                {!targets.rules.length && <p>{localize("No share alerts yet.")}</p>}
                {!!targets.rules.length && <small>{localize("Checked once a minute on a visible dashboard.")} {targets.temporary && 'Only available in this tab.'}</small>}
                <h2>{localize("Recent questions")}</h2>
                {recent.map((item, i) => <button key={i} className="kai-recent" onClick={() => choose(item)}>
                  <span>{item.question}</span><ArrowUpRight size={17} /></button>)}
                {!recent.length ? <p>{localize("No questions yet.")}</p> : <button className="kai-text" onClick={() => {
                  setRecent([]); setCurrent(null); setDraft(''); setError('');
                }}>{localize("Clear questions")}</button>}
              </div> : pending ? <>
                <div className="kai-question">{pending}</div>
                <div className="kai-reply kai-working" role="status">{status}<span aria-hidden="true">…</span></div>
              </> : current ? <>
                <div className="kai-question">{current.question}</div>
                <div className="kai-reply" aria-live="polite">
                  {current.reply.kind === 'answer' ? <div className="kai-copy">{current.reply.text}</div> :
                    current.result && <QuoteCard intent={current.reply} result={current.result}
                      refresh={() => send(current)} store={targets}/>}
                </div>
              </> : <div className="kai-empty">
                <h2>{localize("What are you watching?")}</h2>
                <p>{localize("Give me a stock, your budget and the number of shares you want.")}</p>
                <div className="kai-starters">
                  {examples.map(item => <button key={item} onClick={() => suggest(localize(item))}>{localize(item)}<ArrowUpRight size={16}/></button>)}
                </div>
              </div>}
            </div>
            {!past && <div className="kai-compose">
              {current && !pending && !draft && prompts.length > 0 && <div className="kai-examples">
                {prompts.map(p => <button className="kai-prompt" key={p} onClick={() => suggest(p)}>{p}</button>)}
              </div>}
              <form onSubmit={event => { event.preventDefault(); if (draft.trim()) void send(); }}>
                {error && <div className="kai-error" role="alert">{error}</div>}
                <div className="kai-field">
                  <textarea rows={1} ref={input} maxLength={questionLimit} aria-label={localize("Ask Kerb AI")} value={draft}
                    readOnly={!!pending} placeholder={pending ? localize("One moment…") : current ? localize("Ask a follow-up…") : localize("Ask about a stock…")}
                    onChange={event => { setDraft(event.target.value); setError(''); }}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        if (draft.trim()) void send();
                      }
                    }}/>
                  {/* Distinct DOM nodes prevent Stop from becoming a submit button mid-click. */}
                  {pending ? <button key="stop" type="button" className="kai-send" aria-label={localize("Stop")}
                    onClick={event => { event.preventDefault(); setDraft(restoreDraft.current); cancel(); }}><X size={18}/></button>
                    : <button key="send" className="kai-send" type="submit" aria-label={localize("Send question")} disabled={!draft.trim()}><ArrowUp size={20}/></button>}
                </div>
              </form>
              <div className="kai-note"><a href="/privacy#kerb-ai" target="_blank" rel="noreferrer">{localize("Opus 5.6 via PPQ")}</a> · {current?.reply.kind === 'quote' ? localize("Network fees excluded") : localize("Leave out private details")}</div>
            </div>}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
    {notice && !open && <div className="kai-toast" role="status">
      <Bell size={18}/><button onClick={() => { showPast(true); setOpen(true); targets.dismiss(); }}>
        {notice.intent.ticker} {localize("target reached · View alert")}</button>
      <button aria-label={localize("Dismiss")} onClick={targets.dismiss}><X size={16}/></button>
    </div>}
  </>;
}
