// DSH 0.3.0 split SessionStore and SessionData out of dsh-session; older hosts export SessionStore from dsh-session.
import * as session from '@deepseek-ai/dsh-session';

let DefaultPlugin, SessionClass;
if (session.default) {
  DefaultPlugin = session.default;
  SessionClass = session.Session;
} else {
  const [store, persisted, data] = await Promise.all([
    import('@deepseek-ai/dsh-session-store'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-session-data'),
  ]);
  DefaultPlugin = {
    name: 'test-sessions',
    apply(ctx) {
      ctx.plugin(persisted.default);
      ctx.plugin(store.default);
    },
  };
  SessionClass = store.Session;
  const emptyStateService = { getState: () => undefined, getStates: () => ({}) };
  if (!SessionClass.create) {
    SessionClass.create = (id, seed, header) => {
      const log = session.checkSessionLog(session.SessionId(id), header, seed, undefined, 'snapshot');
      return store.Session.fromData(new data.ArraySessionData(log, emptyStateService), { mode: seed ? 'restore' : 'create' });
    };
  }
  if (!SessionClass.fromRestore) {
    SessionClass.fromRestore = (id, seed, header) => SessionClass.create(id, seed, header);
  }
}

/** Create and announce a live Session on either host generation's SessionStore. */
export async function createLiveSession(ctx, id) {
  if (typeof ctx.sessions.create === 'function') return ctx.sessions.create(id);
  const data = await ctx.sessionData.create(id, {});
  const s = ctx.sessions.prepare(data, { mode: 'create' });
  ctx.sessions.enter(s);
  ctx.sessions.announce(s);
  return s;
}

export default DefaultPlugin;
export const Session = SessionClass;
export const { SessionId } = session;
