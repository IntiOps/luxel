// The site's navigation, shared by every public screen: links by view id; the build writes each
// address from the route table (an absolute path here, because the screens have paths).
import { Link, Row } from '@luxel-framework/ui';

export function Nav() {
  return (
    <Row className="nav">
      <Link to="home" className="nav-link">Home</Link>
      <Link to="pricing" className="nav-link">Pricing</Link>
      <Link to="getting-started" className="nav-link">Getting started</Link>
      <Link to="status" className="nav-link">Status</Link>
      <Link to="account" className="nav-link">Account</Link>
    </Row>
  );
}
