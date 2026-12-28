export function createEnvFactsBar() {
  return function EnvFactsBar({ items = [] }) {
    if (!items.length) return null;
    return (
      <div className="env-facts">
        {items.map(({ k, v, tone }, i) => (
          <span className="env-fact" key={`${k}-${i}`}>
            <span className="k">{k}</span>
            <span className={`v${tone ? ` ${tone}` : ''}`}>{v}</span>
          </span>
        ))}
      </div>
    );
  };
}
