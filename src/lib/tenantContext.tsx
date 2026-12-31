import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  Clinic,
  TenantContext,
  TenantResolutionSource,
  TenantResolutionStatus,
} from '../types';
import {
  buildClinicCssVariables,
  getLegacyRootClinic,
  isLegacySurakshaClinic,
  localConfigClinicRegistry,
  normalizeClinicSlug,
  resolveClinicSyncBySlug,
  type ClinicRegistryAdapter,
} from './clinicConfig';

const TenantReactContext = createContext<TenantContext | null>(null);

interface ResolvedSnapshot {
  status: TenantResolutionStatus;
  clinic: Clinic | null;
  slug: string | null;
  source: TenantResolutionSource;
  errorMessage: string | null;
}

function resolveLocalSnapshot(candidateSlug: string | null): ResolvedSnapshot {
  if (candidateSlug !== null) {
    const normalized = normalizeClinicSlug(candidateSlug);
    if (!normalized) {
      return {
        status: 'invalid',
        clinic: null,
        slug: candidateSlug,
        source: 'url_slug',
        errorMessage: 'Invalid clinic identifier in URL.',
      };
    }

    const resolved = resolveClinicSyncBySlug(normalized);
    if (!resolved) {
      return {
        status: 'invalid',
        clinic: null,
        slug: normalized,
        source: 'url_slug',
        errorMessage: `No registered clinic was found for "${normalized}".`,
      };
    }

    if (resolved.status !== 'active') {
      return {
        status: 'suspended',
        clinic: resolved,
        slug: resolved.slug,
        source: 'url_slug',
        errorMessage:
          resolved.status === 'archived'
            ? 'This clinic portal has been archived.'
            : 'This clinic portal is temporarily suspended.',
      };
    }

    return {
      status: 'ready',
      clinic: resolved,
      slug: resolved.slug,
      source: 'url_slug',
      errorMessage: null,
    };
  }

  const legacyClinic = getLegacyRootClinic();
  return {
    status: legacyClinic.status === 'active' ? 'ready' : 'suspended',
    clinic: legacyClinic,
    slug: legacyClinic.slug,
    source: 'legacy_root',
    errorMessage:
      legacyClinic.status === 'active'
        ? null
        : 'This clinic portal is temporarily suspended.',
  };
}

interface TenantProviderProps {
  /** Initial clinic slug extracted from URL (`/c/:slug`), or null for legacy root routes. */
  initialSlug: string | null;
  /** Optional custom adapter; defaults to Phase 1 read-only local configuration registry. */
  registry?: ClinicRegistryAdapter;
  children: ReactNode;
}

export function TenantProvider({
  initialSlug,
  registry = localConfigClinicRegistry,
  children,
}: TenantProviderProps) {
  const isLocalRegistry = registry === localConfigClinicRegistry;
  const requestIdRef = useRef(0);

  const [snapshot, setSnapshot] = useState<ResolvedSnapshot>(() => {
    if (isLocalRegistry) {
      return resolveLocalSnapshot(initialSlug);
    }
    return {
      status: 'loading',
      clinic: null,
      slug: initialSlug,
      source: initialSlug !== null ? 'url_slug' : 'legacy_root',
      errorMessage: null,
    };
  });

  const resolveBySlug = useCallback(
    async (candidateSlug: string | null) => {
      const reqId = ++requestIdRef.current;

      if (isLocalRegistry) {
        if (reqId === requestIdRef.current) {
          setSnapshot(resolveLocalSnapshot(candidateSlug));
        }
        return;
      }

      setSnapshot({
        status: 'loading',
        clinic: null,
        slug: candidateSlug,
        source: candidateSlug !== null ? 'url_slug' : 'legacy_root',
        errorMessage: null,
      });

      try {
        // Explicit `/c/:slug` route resolution — NEVER falls back to legacy root
        if (candidateSlug !== null) {
          const normalized = normalizeClinicSlug(candidateSlug);
          if (!normalized) {
            if (reqId !== requestIdRef.current) return;
            setSnapshot({
              status: 'invalid',
              clinic: null,
              slug: candidateSlug,
              source: 'url_slug',
              errorMessage: 'Invalid clinic identifier in URL.',
            });
            return;
          }

          const resolved = await registry.resolveBySlug(normalized);
          if (reqId !== requestIdRef.current) return;

          if (!resolved) {
            setSnapshot({
              status: 'invalid',
              clinic: null,
              slug: normalized,
              source: 'url_slug',
              errorMessage: `No registered clinic was found for "${normalized}".`,
            });
            return;
          }

          if (resolved.status !== 'active') {
            setSnapshot({
              status: 'suspended',
              clinic: resolved,
              slug: resolved.slug,
              source: 'url_slug',
              errorMessage:
                resolved.status === 'archived'
                  ? 'This clinic portal has been archived.'
                  : 'This clinic portal is temporarily suspended.',
            });
            return;
          }

          setSnapshot({
            status: 'ready',
            clinic: resolved,
            slug: resolved.slug,
            source: 'url_slug',
            errorMessage: null,
          });
          return;
        }

        // Future custom-domain / subdomain hook
        const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
        if (hostname) {
          const byHost = await registry.resolveByHostname(hostname);
          if (reqId !== requestIdRef.current) return;
          if (byHost) {
            setSnapshot({
              status: byHost.status === 'active' ? 'ready' : 'suspended',
              clinic: byHost,
              slug: byHost.slug,
              source: 'hostname',
              errorMessage:
                byHost.status === 'active'
                  ? null
                  : byHost.status === 'archived'
                  ? 'This clinic portal has been archived.'
                  : 'This clinic portal is temporarily suspended.',
            });
            return;
          }
        }

        if (reqId !== requestIdRef.current) return;
        setSnapshot(resolveLocalSnapshot(null));
      } catch (err) {
        if (reqId !== requestIdRef.current) return;
        console.error('Tenant resolution failed:', err);
        setSnapshot({
          status: 'invalid',
          clinic: null,
          slug: candidateSlug,
          source: candidateSlug !== null ? 'url_slug' : 'legacy_root',
          errorMessage: 'Unable to load clinic configuration.',
        });
      }
    },
    [isLocalRegistry, registry]
  );

  useEffect(() => {
    void resolveBySlug(initialSlug);
    return () => {
      requestIdRef.current += 1;
    };
  }, [initialSlug, resolveBySlug]);

  // Apply clinic CSS custom properties and dynamic document title cleanly
  useEffect(() => {
    if (typeof document === 'undefined') return;

    if (snapshot.status === 'ready' && snapshot.clinic) {
      const rootEl = document.documentElement;
      const vars = buildClinicCssVariables(snapshot.clinic);
      for (const [key, val] of Object.entries(vars)) {
        rootEl.style.setProperty(key, val);
      }
      document.title = `${snapshot.clinic.name} — Appointment Booking`;
      return;
    }

    if (snapshot.status === 'invalid') {
      document.title = 'Clinic Not Found';
    } else if (snapshot.status === 'suspended') {
      document.title = 'Clinic Portal Unavailable';
    }
  }, [snapshot.clinic, snapshot.status]);

  const refreshTenant = useCallback(async () => {
    await resolveBySlug(initialSlug);
  }, [initialSlug, resolveBySlug]);

  const value = useMemo<TenantContext>(
    () => ({
      status: snapshot.status,
      clinic: snapshot.clinic,
      slug: snapshot.slug,
      source: snapshot.source,
      isLegacyRoot: isLegacySurakshaClinic(snapshot.clinic),
      errorMessage: snapshot.errorMessage,
      resolveBySlug,
      refreshTenant,
    }),
    [snapshot, resolveBySlug, refreshTenant]
  );

  return (
    <TenantReactContext.Provider value={value}>{children}</TenantReactContext.Provider>
  );
}

export function useTenant(): TenantContext {
  const ctx = useContext(TenantReactContext);
  if (!ctx) {
    throw new Error('useTenant must be used inside a TenantProvider.');
  }
  return ctx;
}

export function useOptionalTenant(): TenantContext | null {
  return useContext(TenantReactContext);
}
