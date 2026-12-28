import { Component, useEffect, type CSSProperties, type ReactNode } from 'react';
import { tr, useI18n } from '../i18n';
import { reportError } from '../errorReport';
import { uncoverApp } from '../shell/opening';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import './errorBoundary.css';

interface Props {
  /** Which part failed, for the log ("cell", "sidebar", ...). */
  name: string;
  /** What is drawn instead; `retry` draws the children again. */
  fallback: (retry: () => void) => ReactNode;
  children: ReactNode;
}

/**
 * A render error in one part of the window (a cell, the sidebar, a dialog) stays in that part: React would otherwise
 * unmount the whole root and leave a blank window. Terminals keep running in the Pty Host meanwhile.
 */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  componentDidCatch(error: unknown): void {
    reportError('boundary', error instanceof Error ? Object.assign(new Error(`${this.props.name}: ${error.message}`), { stack: error.stack }) : `${this.props.name}: ${String(error)}`);
  }
  retry = (): void => { this.setState({ failed: false }); };
  render(): ReactNode {
    return this.state.failed ? this.props.fallback(this.retry) : this.props.children;
  }
}

/** A cell that failed to draw: its box stays in the grid with a retry (the terminal keeps running behind it). */
export function CellFallback({ style, retry }: { style: CSSProperties; retry: () => void }) {
  const { tr } = useI18n();
  return (
    <div className="cell cell-failed" style={style} role="alert">
      <div className="cell-failed-body">
        <div>{tr('Nie udało się narysować tej komórki.')}</div>
        <Button onClick={retry}>{tr('Spróbuj ponownie')}</Button>
      </div>
    </div>
  );
}

/**
 * A panel (sidebar, right panel) that failed to draw. It reads the language itself: the boundaries of the title bar,
 * the palette and the modals are hoisted elements in App.tsx that never re-render, so their fallback must follow a language change on its own.
 */
export function PanelFallback({ retry, className }: { retry: () => void; className?: string }) {
  const { tr } = useI18n();
  return (
    <div className={`panel-failed ${className ?? ''}`} role="alert">
      <span>{tr('Nie udało się narysować tej części okna.')}</span>
      <Button onClick={retry}>{tr('Spróbuj ponownie')}</Button>
    </div>
  );
}

/** Everything failed to draw (or the start did): the window can be loaded again, the terminals survive a reload. */
export function WindowFallback({ message, retry }: { message?: string; retry?: () => void }) {
  useEffect(uncoverApp, []);
  return (
    <div data-testid="window-fallback" className="app window-failed" role="alert">
      <EmptyState
        icon="warning"
        title={message ?? tr('Nie udało się narysować okna aplikacji.')}
        actions={<>
          {retry && <Button onClick={retry}>{tr('Spróbuj ponownie')}</Button>}
          <Button variant="primary" onClick={() => window.location.reload()}>{tr('Wczytaj okno ponownie')}</Button>
        </>}
      />
    </div>
  );
}
