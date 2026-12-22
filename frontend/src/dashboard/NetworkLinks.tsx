import type { Offer } from '../../../src/markets/model';

const order = ['Ethereum', 'Solana', 'BNB Chain', 'Base'];
const shortName = { 'Robinhood Chain':'RHC', Ethereum:'ETH', Solana:'SOL', 'BNB Chain':'BNB', Base:'Base' };
type Network = Offer['network'] | 'Robinhood Chain';
type Group = { network: Network; indices: number[] };

// Sort a copy only. The API order and route selection are independent of this view.
export const groupOffers = (offers: Offer[]) => [...offers].sort((a,b) =>
  order.indexOf(a.network) - order.indexOf(b.network));

export function NetworkLinks({ native, offers, selected }: {
  native: number; offers: Offer[]; selected: boolean[];
}) {
  const groups: Group[] = [];
  for (let i = 0; i < selected.length; i++) {
    const network = i < native ? 'Robinhood Chain' : offers[i - native].network;
    const previous = groups[groups.length - 1];
    if (previous?.network === network) previous.indices.push(i);
    else groups.push({ network, indices: [i] });
  }
  const end = (i: number) => (i + .5) * 100 / selected.length;
  const middle = (g: Group) => (end(g.indices[0]) + end(g.indices[g.indices.length-1])) / 2;
  const active = (g: Group) => g.indices.some(i => selected[i]);
  const grouped = groups.length > 1;
  return <div className="offer-branches" data-networks={grouped} aria-hidden="true">
    <svg viewBox="0 0 100 100" preserveAspectRatio="none">
      {groups.map(g => <g key={g.network}>
        {grouped && <path className="network-trunk" data-active={active(g)} vectorEffect="non-scaling-stroke"
          d={'M0 50 C27 50 17 ' + middle(g) + ' 50 ' + middle(g)}/>}
        {g.indices.map(i => <path data-active={selected[i]} key={i} vectorEffect="non-scaling-stroke"
          d={grouped ? 'M50 ' + middle(g) + ' C85 ' + middle(g) + ' 72 ' + end(i) + ' 100 ' + end(i)
            : 'M0 50 C44 50 56 ' + end(i) + ' 100 ' + end(i)}/>)}
      </g>)}
    </svg>
    {selected.map((on,i) => <span key={i} data-active={on} style={{ top: end(i) + '%' }}/>)}
    {grouped && groups.map(g => <b className="network-node" data-active={active(g)} key={g.network}
      style={{ top: middle(g) + '%' }} data-short={shortName[g.network]}>{g.network}</b>)}
  </div>;
}
