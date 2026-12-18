
export function SetupLinkNotice({ url, note }: { url: string; note?: string }) {
  return (
    <div className="alert warn">
      <b>One-time setup link (shown once)</b>
      <span>{note || 'Not emailed. Share it with the person through a trusted channel. It expires in 7 days.'}</span>
      <div className="secret">{url}</div>
      <span><button className="btn sm" onClick={() => navigator.clipboard?.writeText(url)}>Copy link</button></span>
    </div>
  );
}
