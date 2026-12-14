import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { Modal } from "../../components/Modal";
import { LoadingRows } from "../../components/Skeleton";
import { TriangleAlert } from "lucide-react";

export function AdminBrand({ children }: { children?: ReactNode }) {
  return (
    <div className="admin-brand">
      <span className="admin-wordmark">FinSight</span>
      <span className="admin-brand-label">Admin</span>
      {children}
    </div>
  );
}

export function AdminPageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="admin-page-header">
      <h1>{title}</h1>
      {children ? <p>{children}</p> : null}
    </header>
  );
}

const STATUS_STYLE: Record<string, string> = {
  ACTIVE: "bg-tint-brand text-tone-brand",
  APPROVED: "bg-tint-brand text-tone-brand",
  SUSPENDED: "bg-tint-danger text-tone-danger",
  REJECTED: "bg-tint-danger text-tone-danger",
  PENDING_VERIFICATION: "bg-tint-neutral text-tone-neutral",
  DELETION_PENDING: "bg-tint-accent text-tone-accent",
  PENDING: "bg-tint-accent text-tone-accent",
};

export function StatusChip({ status, label }: { status: string; label: string }) {
  return <span className={`admin-chip ${STATUS_STYLE[status] ?? STATUS_STYLE.PENDING_VERIFICATION}`}>{label}</span>;
}

export function LoadState({ loading, error, onRetry }: { loading: boolean; error: string | null; onRetry: () => void }) {
  if (error) {
    return (
      <div role="alert" className="admin-incident mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg p-3">
        <TriangleAlert size={17} aria-hidden />
        <span className="min-w-0 break-words">{error}</span>
        <button type="button" onClick={onRetry} className="min-h-tap font-bold underline underline-offset-2">
          Try again
        </button>
      </div>
    );
  }
  if (loading) {
    return <LoadingRows label="Loading…" className="admin-panel mb-4" />;
  }
  return null;
}

export function AdminModal({ children, ...props }: ComponentProps<typeof Modal>) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dialog = body.current?.closest("dialog");
    return () => {
      // Close before removing the native dialog so the browser restores focus.
      if (dialog?.open) dialog.close();
    };
  }, []);
  return <Modal {...props}><div ref={body}>{children}</div></Modal>;
}

export function AdminTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="admin-panel admin-table">
      {children}
    </div>
  );
}
