export const Sample = ({ id, c, testId }: { id: string; c: boolean; testId?: string }) => <div>
  <div data-testid="toast" /><button data-testid="confirm-ok" />
  <span data-testid={`cell-head-${id}`} /><Tile testId={`rail-tile-${id}`} />
  <span data-testid={c ? 'chain-a' : id === 'b' ? `chain-b-${id}` : 'chain-c'} />
  <span data-testid={testId ?? 'fallback'} />
  <span data-testid={`nested-${c ? 'not-an-id' : `also-not-${id}`}`} />
  <span data-testid={pick({ k: 'not-a-result' }) || 'or-default'} />
  <span data-testid={`quote-${c ? "it's" : 'x'}-${id}`} title="after" />
  <span data-testid={c ? `brace-{'${id}'}` : 'after-brace'} />
  <Menu items={[{ label: 'x', testId: 'menu-item-own', onClick: () => {} }, { label: 'y', testId: `menu-dyn-${id}` }]} />
</div>;
export const pause = () => usePagePause({ place: 'page', isPaused: true });
