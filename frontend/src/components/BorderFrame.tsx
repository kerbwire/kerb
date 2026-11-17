/** A separate photographic foreground. Mirrored pixels keep both sides balanced. */
export function BorderFrame({className='',priority=false}:{className?:string,priority?:boolean}) {
  return <div className={`border-art ${className}`} aria-hidden="true" data-layer="foreground-photo">
    <img className="border-art-left" src="/media/border-corner-v2.png" alt="" loading={priority?'eager':'lazy'} decoding="async"/>
    <img className="border-art-right" src="/media/border-corner-v2.png" alt="" loading={priority?'eager':'lazy'} decoding="async"/>
  </div>;
}
