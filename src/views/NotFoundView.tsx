import { href } from '../state/router';

export function NotFoundView({ what = 'This page' }: { what?: string }) {
  return (
    <div className="card empty" role="status">
      <h1 style={{ fontSize: 22, marginBottom: 8 }}>{what} was not found</h1>
      <p>The link may be out of date. Everything else is still here.</p>
      <p style={{ marginTop: 14 }}>
        <a className="btn btn-primary" href={href({ name: 'home' })}>
          Back to all accounts
        </a>
      </p>
    </div>
  );
}
