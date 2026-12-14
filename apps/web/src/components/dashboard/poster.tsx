"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { t } from "@/i18n";
import { API_ORIGIN } from "@/lib/api";
import { clearSession, getSession, type Session } from "@/lib/session";
import { ErrorNote, Spinner } from "../ui";
import { SidebarButton } from './shell';
import { ThemeToggle } from '../theme-toggle';

const p = t.dashboard.posterPage;

/** The shop's QR poster (the same PDF the API makes), shown with a download button. */
export function Poster() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const s = getSession();
    if (!s) return router.replace("/login");
    setSession(s);
    let made: string | null = null;
    fetch(`${API_ORIGIN}/api/shop/poster.pdf`, {
      headers: { authorization: `Bearer ${s.token}` },
    })
      .then(async (res) => {
        if (res.status === 401) {
          clearSession();
          return router.replace("/login");
        }
        if (!res.ok) throw new Error();
        made = URL.createObjectURL(await res.blob());
        setUrl(made);
      })
      .catch(() => setError(t.errors.generic));
    return () => {
      if (made) URL.revokeObjectURL(made);
    };
  }, [router]);

  if (!session) return null;

  return (
    <div className="min-h-dvh">
      <header className="border-b border-hairline bg-sheet">
        <div className="flex items-center gap-3 px-4 py-3 lg:px-6">
          <SidebarButton />
          <h1 className="min-w-0 truncate font-display text-lead font-semibold">
            {session.shop.name}{" "}
            <span className="font-normal text-graphite">
              / {t.dashboard.nav.poster}
            </span>
          </h1>
          <ThemeToggle className="ml-auto flex-none text-graphite hover:text-toner" />
        </div>
      </header>
      <main className="grid max-w-3xl gap-5 px-4 py-6 lg:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <p className="max-w-xl text-graphite">{p.intro}</p>
          {url && (
            <a
              href={url}
              download={`${session.shop.slug}-qr-poster.pdf`}
              className="inline-flex min-h-12 items-center justify-center gap-2 rounded-sheet bg-cyan-ink px-5 font-semibold text-white hover:bg-cyan-deep"
            >
              <svg
                aria-hidden
                viewBox="0 0 24 24"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
              </svg>
              {p.download}
            </a>
          )}
        </div>
        {error && <ErrorNote>{error}</ErrorNote>}
        {!url && !error && (
          <p className="flex items-center gap-2 text-graphite">
            <Spinner className="h-4 w-4" /> {p.loading}
          </p>
        )}
        {url && (
          <object
            data={`${url}#toolbar=0&view=FitH`}
            type="application/pdf"
            aria-label={t.dashboard.nav.poster}
            className="h-[80vh] w-full rounded-sheet border border-hairline bg-sheet"
          >
            <p className="p-6 text-graphite">{p.noPreview}</p>
          </object>
        )}
      </main>
    </div>
  );
}
