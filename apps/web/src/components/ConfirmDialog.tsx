import { Modal } from '@mantine/core';
import type { ReactNode } from 'react';
import { Button } from './Button';

// Asks before an action that cannot be undone or changes someone else's work (D-087). The
// dialog names the action on its confirm button ("Retire machine", never "OK"); focus starts
// on Cancel, so Enter never confirms by accident.

export function ConfirmDialog({
  opened,
  title,
  children,
  confirmLabel,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  opened: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal opened={opened} onClose={onCancel} title={title} className="mc-dialog">
      <div className="mc-dialog-body">{children}</div>
      <div className="mc-dialog-actions">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
