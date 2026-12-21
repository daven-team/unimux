export const Sample = ({ id }: { id: string }) => <div>
  <div data-testid="toast" /><button data-testid="confirm-ok" />
  <span data-testid={`cell-head-${id}`} /><Tile testId={`rail-tile-${id}`} />
</div>;
