import { mount, mountCallback } from "lithent";

export interface ConfirmModalProps {
  title: string;
  message: string;
  confirmLabel: string;
  checkboxLabel?: string;
  busy?: boolean;
  onConfirm: (checked: boolean) => void;
  onCancel: () => void;
}

export const ConfirmModal = mount<ConfirmModalProps>((renew) => {
  let checked = false;
  let isBusy = false;
  let currentCancel: () => void = () => {};

  mountCallback(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBusy) currentCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (props) => {
    isBusy = Boolean(props.busy);
    currentCancel = props.onCancel;
    if (!props.checkboxLabel && checked) {
      checked = false;
    }

    return (
      <div
        class="modal-backdrop"
        onClick={(e: MouseEvent) => {
          if (e.target === e.currentTarget && !isBusy) {
            props.onCancel();
          }
        }}
      >
        <div class="modal-card" role="dialog" aria-modal="true">
          <h3 class="modal-title">{props.title}</h3>
          <p class="modal-body">{props.message}</p>
          {props.checkboxLabel ? (
            <label class="checkbox-row">
              <input
                type="checkbox"
                checked={checked}
                disabled={isBusy}
                onChange={(e: Event) => {
                  checked = (e.target as HTMLInputElement).checked;
                  renew();
                }}
              />
              <span>{props.checkboxLabel}</span>
            </label>
          ) : null}
          <div class="modal-actions">
            <button
              type="button"
              class="btn"
              disabled={isBusy}
              onClick={() => props.onCancel()}
            >
              Cancel
            </button>
            <button
              type="button"
              class="btn btn-danger"
              disabled={isBusy}
              onClick={() => props.onConfirm(Boolean(props.checkboxLabel) && checked)}
            >
              {isBusy ? "Working..." : props.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    );
  };
});
