import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Popcorn } from 'lucide-react';
import { watchPath } from '../lib/format';
import { useProfile } from '../lib/queries';
import { isLinkedCode, lastLinkedCode, linkedSession, localMediaId, parseLinkedCode } from '../lib/together';
import { Button, Input, Spinner } from '../components/ui';

/**
 * /together[/:code] — join a watch-together session of Nova apps (each with its own server) by its code: once one
 * of the others answers, this opens what they are watching, played from this app's own sources.
 */
export default function Together() {
  const { code: param = '' } = useParams();
  const code = isLinkedCode(param) ? param : null;
  return code ? <Joining code={code} /> : <EnterCode invalid={Boolean(param)} />;
}

function EnterCode({ invalid }: { invalid: boolean }) {
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [error, setError] = useState(invalid ? "That isn't a session code." : null);
  const last = lastLinkedCode();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const c = parseLinkedCode(value);
    if (!c) return setError('A code looks like k7m2-x9qp-4hdt.');
    navigate(`/together/${c}`, { replace: true });
  };
  return (
    <div className="grid min-h-dvh place-items-center px-6">
      <form onSubmit={submit} className="w-full max-w-sm text-center">
        <Popcorn className="mx-auto size-10 text-accent" />
        <h1 className="mt-4 font-display text-3xl font-bold">Watch together</h1>
        <p className="mt-2 text-sm text-muted">Enter the code a friend shared from their Nova app. You'll each play it from your own Nova, in step.</p>
        <Input autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="k7m2-x9qp-4hdt" className="mt-6 text-center font-mono text-lg tracking-widest" aria-label="Session code" />
        {error && <p className="mt-2 text-sm text-bad">{error}</p>}
        <Button type="submit" variant="white" className="mt-4 w-full">
          Join
        </Button>
        {last && (
          <button type="button" onClick={() => navigate(`/together/${last}`, { replace: true })} className="mt-3 text-sm text-muted underline-offset-4 hover:text-fg hover:underline">
            Rejoin {last}
          </button>
        )}
        <p className="mt-8 text-xs text-faint">To start one, open a title and choose Together, or Watch together in the player's menu.</p>
        <button type="button" onClick={() => navigate('/')} className="mt-4 text-sm text-muted hover:text-fg">
          Back
        </button>
      </form>
    </div>
  );
}

function Joining({ code }: { code: string }) {
  const navigate = useNavigate();
  const profile = useProfile();
  const session = linkedSession(code);
  const snap = useSyncExternalStore(
    (f) => session.listen(f),
    () => session.getSnapshot(),
  );
  const [waitedLong, setWaitedLong] = useState(false);

  useEffect(() => {
    session.retain();
    const t = window.setTimeout(() => setWaitedLong(true), 30_000);
    return () => {
      window.clearTimeout(t);
      session.release();
    };
  }, [session]);
  useEffect(() => {
    if (profile) session.setMe(profile.name, profile.avatar ?? null);
  }, [session, profile]);
  useEffect(() => {
    const target = snap.target;
    if (!target) return;
    let cancelled = false;
    void localMediaId(target).then((mediaId) => {
      if (!cancelled) navigate(watchPath({ mediaId, season: target.season, episode: target.episode }, { room: code }), { replace: true });
    });
    return () => {
      cancelled = true;
    };
  }, [snap.target, code, navigate]);

  const others = snap.members.length - 1;
  return (
    <div className="grid min-h-dvh place-items-center px-6 text-center">
      <div className="flex max-w-sm flex-col items-center gap-4">
        <Spinner className="size-8" />
        <p className="text-muted">{!snap.connected ? 'Connecting…' : others > 0 ? `Found ${snap.members.slice(1).map((m) => m.name).join(', ')}…` : `Looking for the others in ${code}…`}</p>
        {waitedLong && !others && (
          <p className="text-sm text-faint">Nobody has answered yet. The session lasts while someone is in it: if everyone left, start a new one. Nova keeps looking while this page is open.</p>
        )}
        <Button variant="ghost" onClick={() => navigate('/together', { replace: true })}>
          Use another code
        </Button>
      </div>
    </div>
  );
}
