/** What moves the view and the flow as a whole, at the lower edge of the canvas. */
import type { Ref } from 'react';
import { useI18n } from '../../i18n';
import { Button, IconButton } from '../../ui';

interface Props {
  /** The words of the zoom: the camera writes them past React. */
  zoomRef: Ref<HTMLSpanElement>;
  onZoom: (direction: 1 | -1) => void;
  onFull: () => void;
  onFit: () => void;
  /** Absent while everything lies where the canvas puts it. */
  onTidy?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onAdd: (button: HTMLElement) => void;
}

export function FlowTools({ zoomRef, onZoom, onFull, onFit, onTidy, onUndo, onRedo, onAdd }: Props) {
  const { tr } = useI18n();
  return (
    <div className="flow-tools" role="toolbar" aria-label={tr('Narzędzia kanwy')} data-keeps-clear="">
      <div className="flow-tools__group">
        <IconButton icon="minus" size="sm" label={tr('Pomniejsz')} testId="flow-zoom-out" onClick={() => onZoom(-1)} />
        <Button variant="ghost" size="sm" className="flow-tools__zoom" title={tr('Pokaż w pełnym rozmiarze')} testId="flow-zoom-full" onClick={onFull}><span ref={zoomRef}>100%</span></Button>
        <IconButton icon="plus" size="sm" label={tr('Powiększ')} testId="flow-zoom-in" onClick={() => onZoom(1)} />
        <IconButton icon="maximize" size="sm" label={tr('Pokaż całość')} testId="flow-fit" onClick={onFit} />
        <IconButton icon="layout" size="sm" label={tr('Uporządkuj')} disabled={!onTidy} testId="flow-tidy" onClick={onTidy} />
        <IconButton icon="undo" size="sm" label={tr('Cofnij')} disabled={!onUndo} testId="flow-undo" onClick={onUndo} />
        <IconButton icon="redo" size="sm" label={tr('Ponów zmianę')} disabled={!onRedo} testId="flow-redo" onClick={onRedo} />
      </div>
      <div className="flow-tools__add"><Button variant="ghost" size="sm" icon="plus" aria-haspopup="menu" testId="flow-add" onClick={(e) => onAdd(e.currentTarget)}>{tr('Dodaj krok')}</Button></div>
    </div>
  );
}
