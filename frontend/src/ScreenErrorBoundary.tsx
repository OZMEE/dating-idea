import { AlertCircle } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { Empty } from './ui';

interface ScreenErrorBoundaryProps {
  children: ReactNode;
  title?: string;
  onExit?: () => void;
}

export class ScreenErrorBoundary extends Component<ScreenErrorBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { title = 'Не удалось открыть приложение', onExit } = this.props;
    return (
      <Empty icon={<AlertCircle size={27} />} title={title}>
        <div className="dialog-actions">
          {onExit && (
            <button className="button primary" onClick={onExit}>
              На главную
            </button>
          )}
          <button className="button secondary" onClick={() => location.reload()}>
            Перезагрузить страницу
          </button>
        </div>
      </Empty>
    );
  }
}
