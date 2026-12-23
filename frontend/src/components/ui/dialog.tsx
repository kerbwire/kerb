import { localize } from '../../locale';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';

type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  returnFocus?: RefObject<HTMLElement | null>;
};

export function Dialog({ open, onOpenChange, title, description, children, returnFocus }: DialogProps) {
  return <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="dialog-overlay"/>
      <DialogPrimitive.Content className="dialog-content layer-frame" onCloseAutoFocus={event => {
        const trigger = returnFocus?.current;
        if (trigger?.isConnected && trigger.getClientRects().length) {
          event.preventDefault();
          trigger.focus({ preventScroll: true });
        }
      }}>
        <DialogPrimitive.Title className="dialog-title">{title}</DialogPrimitive.Title>
        <DialogPrimitive.Description className="dialog-description">{description || 'Review the details below.'}</DialogPrimitive.Description>
        {children}
        <DialogPrimitive.Close className="dialog-close" aria-label={localize("Close dialog")}><X size={20}/></DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>;
}
