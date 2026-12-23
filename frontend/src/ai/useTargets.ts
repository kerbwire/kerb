import { useCallback, useEffect, useRef, useState } from 'react';
import { alertStore, compare, maxAlerts, parseTargets, reached, targetId, type Target } from './market';

const interval = 60_000;
function read() {
  try { return parseTargets(localStorage.getItem(alertStore)); } catch { return []; }
}

// Only public quote reads happen here. A visible dashboard is required even if the dialog is closed.
export function useTargets() {
  const [rules, setRules] = useState(read);
  const [temporary, setTemporary] = useState(false);
  const [notice, setNotice] = useState<Target | null>(null);
  const current = useRef(rules);
  const checked = useRef(new Map<string, number>());
  const update = useCallback((apply: (state: Target[]) => Target[]) => {
    let prior = current.current;
    try { if (!temporary) prior = parseTargets(localStorage.getItem(alertStore)); } catch { /* tab copy */ }
    const next = apply(prior);
    if (prior === next) return;
    current.current = next;
    try { localStorage.setItem(alertStore, JSON.stringify(next)); setTemporary(false); }
    catch { setTemporary(true); }
    setRules(next);
  }, [temporary]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!temporary && (event.key === alertStore || event.key === null)) {
        current.current = read();
        setRules(current.current);
      }
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [temporary]);

  useEffect(() => {
    if (!rules.some(r => !r.hit)) return;
    let active: AbortController | undefined;
    let timer: number;
    const stop = () => { window.clearTimeout(timer); active?.abort(); };
    const schedule = () => {
      stop();
      if (document.visibilityState !== 'visible') return;
      const due = rules.filter(r => !r.hit).map(r => ({
        rule: r, time: Math.max(checked.current.get(targetId(r)) ?? 0, r.since) + interval,
      })).sort((a, b) => a.time - b.time)[0];
      if (!due) return;
      const { rule, time } = due;
      timer = window.setTimeout(async () => {
        if (document.visibilityState !== 'visible') return;
        const id = targetId(rule);
        const controller = active = new AbortController();
        checked.current.set(id, Date.now());
        try {
          const { selected } = await compare(rule.intent, controller.signal);
          if (!controller.signal.aborted && document.visibilityState === 'visible' && reached(rule, selected)) {
            update(prior => {
              const matching = prior.find(r => targetId(r) === id && r.since === rule.since && !r.hit);
              if (!matching) return prior;
              const hit = { ...matching, hit: selected.observed };
              setNotice(hit);
              return prior.map(r => r === matching ? hit : r);
            });
          }
        } catch { /* Unavailable or stale data cannot trigger a target. */ }
        if (!controller.signal.aborted) schedule();
      }, Math.max(0, time - Date.now()));
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => { stop(); document.removeEventListener('visibilitychange', schedule); };
  }, [rules, update]);

  function add(rule: Target) {
    let saved = false;
    update(prior => {
      if (prior.length >= maxAlerts || prior.some(r => targetId(r) === targetId(rule))) return prior;
      saved = true;
      return [...prior, rule];
    });
    return saved;
  }
  function remove(rule: Target) {
    const id = targetId(rule);
    if (notice && targetId(notice) === id) setNotice(null);
    checked.current.delete(id);
    update(prior => prior.filter(r => targetId(r) !== id));
  }
  return { rules, temporary, notice, dismiss: () => setNotice(null), add, remove };
}
export type TargetStore = ReturnType<typeof useTargets>;
