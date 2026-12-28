import { Icon } from '../../components/Icon/Icon';
import './ConnectionErrorPage.scss';

export function ConnectionErrorPage() {
  return (
    <div className="lo-connection-error">
      <div className="lo-connection-error__content">
        <div className="lo-connection-error__icon">
          <Icon name="alert" size={28} />
        </div>
        <h1 className="lo-connection-error__title">Connection Lost</h1>
        <p className="lo-connection-error__message">
          Unable to connect to the server. Please check your connection and try again.
        </p>
        <button 
          onClick={() => window.location.reload()} 
          className="lo-connection-error__button"
        >
          Reload
        </button>
      </div>
    </div>
  );
}