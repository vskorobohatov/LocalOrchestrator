import { Link } from 'react-router-dom';
import { Icon } from '../../components/Icon/Icon';
import './NotFoundPage.scss';

export function NotFoundPage() {
  return (
    <div className="lo-notfound">
      <div className="lo-notfound__content">
        <div className="lo-notfound__icon">
          <Icon name="alert" size={28} />
        </div>
        <h1 className="lo-notfound__title">404 - Page Not Found</h1>
        <p className="lo-notfound__message">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <Link to="/" className="lo-notfound__button">
          Go to Home
        </Link>
      </div>
    </div>
  );
}