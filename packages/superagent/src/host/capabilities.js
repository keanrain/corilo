// Read-only DSH host capability probes with clean graceful degradation.

const RECORDABLE_SPEECH_PHASES = new Set(['ready', 'standby', 'waking']);

function getService(ctx, name) {
  if (!ctx) return null;
  try {
    if (typeof ctx.get === 'function') return ctx.get(name) ?? null;
    return ctx[name] ?? null;
  } catch {
    return null;
  }
}

export function detectWorktrees(ctx) {
  const svc = getService(ctx, 'worktrees');
  const available = Boolean(svc && typeof svc.create === 'function');
  return {
    available,
    dshWorktreeAvailable: available,
    engine: 'git-ops',
    supportsDiffMerge: false,
  };
}

export function detectAgentTeams(ctx, masterAgent) {
  const svc = getService(ctx, 'agentTeams');
  const available = Boolean(
    svc && typeof svc.isEnabled === 'function' && typeof svc.listTasks === 'function',
  );
  if (!available) {
    return {
      available: false,
      enabled: false,
      taskCount: 0,
      writeScopeWarningCount: 0,
    };
  }
  if (!masterAgent) {
    return {
      available: true,
      enabled: false,
      taskCount: 0,
      writeScopeWarningCount: 0,
    };
  }
  try {
    const enabled = Boolean(svc.isEnabled(masterAgent));
    const rawTasks = enabled ? svc.listTasks(masterAgent) : [];
    const tasks = Array.isArray(rawTasks) ? rawTasks : [];
    const writeScopeWarningCount = tasks.reduce(
      (n, t) => n + (Array.isArray(t?.writeScopeWarnings) ? t.writeScopeWarnings.length : 0),
      0,
    );
    return {
      available: true,
      enabled,
      taskCount: tasks.length,
      writeScopeWarningCount,
    };
  } catch {
    return {
      available: true,
      enabled: false,
      taskCount: 0,
      writeScopeWarningCount: 0,
    };
  }
}

export function detectVoiceInput(ctx) {
  const stt = getService(ctx, 'speechToText');
  const controller = getService(ctx, 'speechController');
  const hasCatalog = Boolean(controller && typeof controller.catalog === 'function');
  const hasSnapshot = Boolean(stt && typeof stt.snapshot === 'function');
  const apiAvailable = hasCatalog;

  if (!hasCatalog && !hasSnapshot) {
    return {
      enabled: false,
      ready: false,
      apiAvailable: false,
      phase: null,
      selection: null,
      providers: [],
    };
  }

  let snapshot = null;
  try {
    // Strictly read-only: NEVER call prepare() or configure().
    snapshot = hasCatalog ? controller.catalog() : stt.snapshot();
  } catch {
    return {
      enabled: true,
      ready: false,
      apiAvailable,
      phase: null,
      selection: null,
      providers: [],
    };
  }

  const selection = snapshot?.selection ?? null;
  const rawProviders = Array.isArray(snapshot?.providers) ? snapshot.providers : [];
  const providers = rawProviders.map((p) => {
    const phase = p?.preparation?.phase ?? null;
    return {
      id: p?.id ?? '',
      name: p?.name || p?.id || '',
      location: p?.location ?? null,
      phase,
      ready: Boolean(phase && RECORDABLE_SPEECH_PHASES.has(phase)),
    };
  });

  let activeProvider = null;
  if (selection?.providerId) {
    activeProvider = providers.find((p) => p.id === selection.providerId) ?? null;
  } else {
    activeProvider = providers.find((p) => p.ready) ?? providers[0] ?? null;
  }

  const phase = activeProvider?.phase ?? null;
  const ready = Boolean(phase && RECORDABLE_SPEECH_PHASES.has(phase));

  return {
    enabled: true,
    ready,
    apiAvailable,
    phase,
    selection,
    providers,
  };
}
