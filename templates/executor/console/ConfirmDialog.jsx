export function createConfirmDialog({ useT, translations }) {
  return function ConfirmDialog({
    open,
    title,
    body,
    confirmText,
    cancelText,
    danger = false,
    busy = false,
    onConfirm,
    onCancel,
  }) {
    const t = useT(translations);
    if (!open) return null;
    return (
      <div className="modal-mask" onClick={onCancel}>
        <div
          className="modal"
          role="dialog"
          aria-modal="true"
          aria-label={typeof title === 'string' ? title : undefined}
          onClick={(e) => e.stopPropagation()}
        >
          {title != null && <h3>{title}</h3>}
          {body != null && <p className="modal-sub">{body}</p>}
          <div className="row wrap">
            <button type="button" className="btn" onClick={onCancel}>
              {cancelText ?? t['取消']}
            </button>
            <button
              type="button"
              className={`btn ${danger ? 'danger' : 'primary'}`}
              onClick={onConfirm}
              disabled={busy}
            >
              {confirmText ?? t['确认']}
            </button>
          </div>
        </div>
      </div>
    );
  };
}
