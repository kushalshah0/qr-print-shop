import type { ButtonHTMLAttributes, ReactNode } from 'react';

/** The three inks as a tiny printer test strip; the only brand mark. */
export function InkStrip({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden className={`inline-flex h-1 w-9 overflow-hidden rounded-full ${className}`}>
      <span className="flex-1 bg-cyan-ink" />
      <span className="flex-1 bg-yellow-ink" />
      <span className="flex-1 bg-magenta-ink" />
    </span>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'quiet' | 'outline'; busy?: boolean };

export function Button({ variant = 'primary', busy, className = '', children, disabled, ...rest }: ButtonProps) {
  const base =
    'inline-flex min-h-12 items-center justify-center gap-2 rounded-sheet px-5 text-base font-semibold transition-colors disabled:opacity-45';
  const styles = {
    primary: 'bg-cyan-ink text-white hover:bg-cyan-deep active:bg-cyan-deep',
    outline: 'border border-hairline bg-sheet text-toner hover:border-graphite',
    quiet: 'min-h-11 px-0 text-cyan-ink underline-offset-4 hover:underline',
  }[variant];
  return (
    <button className={`${base} ${styles} ${className}`} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {children}
    </button>
  );
}

/** Errors: Magenta ink with an icon and a sentence, never colour alone. */
export function ErrorNote({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <p role="alert" className={`flex items-start gap-2 text-small text-magenta-ink ${className}`}>
      <svg aria-hidden viewBox="0 0 16 16" className="mt-0.5 h-4 w-4 flex-none" fill="currentColor">
        <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.75 3.5h1.5v5h-1.5v-5Zm0 6.25h1.5v1.5h-1.5v-1.5Z" />
      </svg>
      <span>{children}</span>
    </p>
  );
}

/** Two- or three-way choice, e.g. B/W | Colour. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="min-w-0" disabled={disabled}>
      <legend className="sr-only">{label}</legend>
      <div className="flex rounded-sheet border border-hairline bg-paper p-0.5">
        {options.map((o) => (
          <label
            key={o.value}
            className={`relative flex min-h-11 flex-1 items-center justify-center rounded-[4px] px-3 text-small font-semibold transition-colors has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-cyan-ink ${
              value === o.value ? 'bg-toner text-white' : 'text-graphite hover:text-toner'
            }`}
          >
            <input type="radio" className="sr-only" checked={value === o.value} onChange={() => onChange(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Fixed bottom bar: the live price beside the main action, within thumb reach. */
/** Fixed to the bottom of the phone screen. `inlineOnWide`: on a wide screen it sits in the page instead. */
export function BottomBar({ children, inlineOnWide = false }: { children: ReactNode; inlineOnWide?: boolean }) {
  return (
    <>
      <div aria-hidden className={`h-4 ${inlineOnWide ? 'md:hidden' : ''}`} />
      <div
        className={`fixed inset-x-0 bottom-0 z-10 border-t border-hairline bg-sheet pb-[env(safe-area-inset-bottom)] ${
          inlineOnWide ? 'md:static md:mt-6 md:border-0 md:bg-transparent md:pb-0' : ''
        }`}
      >
        <div className={`mx-auto flex max-w-xl items-center gap-4 px-4 py-3 ${inlineOnWide ? 'md:mx-0 md:max-w-md md:p-0' : ''}`}>{children}</div>
      </div>
    </>
  );
}

export function Spinner({ className = '' }: { className?: string }) {
  return <span aria-hidden className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none ${className}`} />;
}
