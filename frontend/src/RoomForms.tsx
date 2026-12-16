import { Check, House, Plus, ScanLine } from 'lucide-react';
import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { normalizeInviteInput, validInviteCode } from './invitations';
import { cuisines, defaultFilters, genres } from './roomFilters';
import type { CustomOption } from './roomPaths';
import type { Filters, Mode } from './types';
import { CloseButton, Dialog, ModeIcon, Notice, modeLabel, submit } from './ui';

const radiusOptions = [
  [500, '500 м'],
  [1500, '1,5 км'],
  [3000, '3 км'],
  [5000, '5 км'],
] as const;

const ROOM_TITLE_LIMIT = 100;
const OPTION_TITLE_LIMIT = 120;
const OPTION_DESCRIPTION_LIMIT = 500;
const MIN_FILM_YEAR = 1900;
const MAX_FILM_YEAR = 2100;

function exceedsTextLimit(value: string, limit: number) {
  // API считает символы Unicode. HTML maxLength считает единицы UTF-16 и обрезает эмодзи раньше срока.
  return value.length > limit && Array.from(value).length > limit;
}

function validFilmYear(year: number) {
  return Number.isInteger(year) && year >= MIN_FILM_YEAR && year <= MAX_FILM_YEAR;
}

function withSavedOptions<T extends string | number>(
  options: readonly (readonly [T, string])[],
  saved: T,
  selected: T,
  label: (value: T) => string,
): readonly (readonly [T, string])[] {
  const missing = [...new Set([saved, selected])]
    .filter((value) => value !== '' && !options.some(([preset]) => preset === value))
    .map((value) => [value, label(value)] as const);
  return [...missing, ...options];
}

interface FormState {
  busy: boolean;
  error: string;
}

type SettingsProps = FormState & {
  feedback?: ReactNode;
  onClose: () => void;
  needsVerification?: (title: string, filters: Filters) => boolean;
} & (
    | {
        kind: 'standard';
        mode: Mode | null;
        existing?: { title: string };
        onSave: (title: string, startNew?: boolean) => void;
      }
    | {
        kind: 'game';
        mode: Mode;
        existing?: { title: string; filters: Filters };
        onSave: (title: string, filters: Filters, startNew?: boolean) => void;
      }
  );

export function RoomSettingsDialog(props: SettingsProps) {
  const { mode, existing, onClose, busy, error } = props;
  const [editedTitle, setTitle] = useState<string>();
  const [defaults] = useState(defaultFilters);
  const [editedFilters, setFilters] = useState<Partial<Filters>>({});
  const savedFilters = props.kind === 'game' ? (props.existing?.filters ?? defaults) : defaults;
  // Черновик хранит только правки. Остальные поля обновляются вместе со снимком комнаты.
  const title = editedTitle ?? existing?.title ?? '';
  const filters = { ...savedFilters, ...editedFilters };
  const titleRef = useRef<HTMLInputElement>(null);
  const defaultTitle = mode === 'cinema' ? 'Киновечер' : 'Встреча с друзьями';
  const name = title.trim() || (existing ? '' : defaultTitle);
  const titleTooLong = exceedsTextLimit(name, ROOM_TITLE_LIMIT);
  const verifying = !existing && props.needsVerification?.(name, filters);
  const submitLabel = verifying
    ? 'Проверить создание'
    : existing
      ? 'Сохранить настройки'
      : 'Создать комнату';
  const caption = existing ? 'Настройки комнаты' : 'Создать комнату';
  const cinema = props.kind === 'game' && mode === 'cinema';
  const places = props.kind === 'game' && mode === 'places';
  // Общая проверка применяется к отправке формы и к отдельной кнопке повторного создания.
  const invalidFrom = cinema && !validFilmYear(filters.year_from);
  const invalidTo = cinema && !validFilmYear(filters.year_to);
  const reversedYears = cinema && !invalidFrom && !invalidTo && filters.year_from > filters.year_to;
  const yearError =
    invalidFrom || invalidTo
      ? `Укажите целые годы от ${MIN_FILM_YEAR} до ${MAX_FILM_YEAR}.`
      : reversedYears
        ? 'Проверьте диапазон годов.'
        : '';
  const canSave = !busy && Boolean(name) && !titleTooLong && !yearError;

  function setFilter<K extends keyof Filters>(key: K, value: Filters[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function save(startNew = false) {
    if (!canSave) return;
    if (props.kind === 'game') props.onSave(name, filters, startNew);
    else props.onSave(name, startNew);
  }

  return (
    <Dialog title={caption} onClose={onClose} initialFocus={titleRef}>
      <CloseButton onClose={onClose} disabled={busy} />
      <span className={'section-icon ' + (mode ?? '')}>
        <ModeIcon mode={mode} />
      </span>
      <h2>{caption}</h2>
      {mode && <p className="subtle dialog-lead">{modeLabel[mode]}</p>}
      {props.kind === 'standard' && !existing && (
        <p className="subtle dialog-lead">Добавьте свои варианты в комнате.</p>
      )}
      <form className="form" aria-busy={busy} onSubmit={submit(save)}>
        <label>
          Название комнаты
          <input
            ref={titleRef}
            disabled={busy}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={existing ? undefined : defaultTitle}
            required={Boolean(existing)}
            aria-invalid={titleTooLong || undefined}
          />
        </label>
        {cinema && (
          <>
            <label>
              Жанр
              <select
                disabled={busy}
                value={filters.genre}
                onChange={(event) => setFilter('genre', event.target.value)}
              >
                <option value="">Любой жанр</option>
                {withSavedOptions(genres, savedFilters.genre, filters.genre, (value) => value).map(
                  ([value, name]) => (
                    <option value={value} key={value}>
                      {name}
                    </option>
                  ),
                )}
              </select>
            </label>
            <div className="form-row">
              <label>
                Год от
                <input
                  type="number"
                  disabled={busy}
                  min={MIN_FILM_YEAR}
                  max={MAX_FILM_YEAR}
                  required
                  aria-invalid={invalidFrom || reversedYears || undefined}
                  value={filters.year_from || ''}
                  onChange={(event) => setFilter('year_from', Number(event.target.value))}
                />
              </label>
              <label>
                Год до
                <input
                  type="number"
                  disabled={busy}
                  min={MIN_FILM_YEAR}
                  max={MAX_FILM_YEAR}
                  required
                  aria-invalid={invalidTo || reversedYears || undefined}
                  value={filters.year_to || ''}
                  onChange={(event) => setFilter('year_to', Number(event.target.value))}
                />
              </label>
            </div>
          </>
        )}
        {places && (
          <div className="form-row">
            <label>
              Кухня
              <select
                disabled={busy}
                value={filters.cuisine}
                onChange={(event) => setFilter('cuisine', event.target.value)}
              >
                <option value="">Любая кухня</option>
                {withSavedOptions(cuisines, savedFilters.cuisine, filters.cuisine, (value) => value).map(
                  ([value, name]) => (
                    <option value={value} key={value}>
                      {name}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              Радиус
              <select
                disabled={busy}
                value={filters.radius}
                onChange={(event) => setFilter('radius', Number(event.target.value))}
              >
                {withSavedOptions(
                  radiusOptions,
                  savedFilters.radius,
                  filters.radius,
                  (value) => value.toLocaleString('ru-RU', { maximumSignificantDigits: 21 }) + ' м',
                ).map(([value, name]) => (
                  <option value={value} key={value}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <Notice>
          {!name
            ? 'Введите название комнаты.'
            : titleTooLong
              ? `Название комнаты должно содержать до ${ROOM_TITLE_LIMIT} символов.`
              : yearError || error}
        </Notice>
        <button className="button primary wide" disabled={!canSave}>
          {existing ? <Check size={19} /> : <Plus size={19} />}
          {busy ? (verifying ? 'Подождите…' : 'Сохраняем…') : submitLabel}
        </button>
        {verifying && (
          <>
            <p className="subtle">Первая запись ещё может завершиться и создать комнату.</p>
            <button
              type="button"
              className="button secondary wide"
              disabled={!canSave}
              onClick={() => save(true)}
            >
              Создать отдельную комнату
            </button>
          </>
        )}
      </form>
      {props.feedback}
    </Dialog>
  );
}

interface JoinProps extends FormState {
  onJoin: (code: string) => void;
  initial?: string;
  blocked?: boolean;
}

export function JoinDialog({
  onClose,
  onJoin,
  busy,
  blocked,
  error,
  initial,
}: JoinProps & { onClose: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog title="Войти по коду" onClose={onClose} initialFocus={inputRef}>
      <CloseButton onClose={onClose} disabled={busy} />
      <span className="section-icon cinema">
        <ScanLine size={22} />
      </span>
      <h2>Войти по коду</h2>
      <p className="subtle dialog-lead">Введите код из приглашения.</p>
      <JoinForm
        onJoin={onJoin}
        busy={busy}
        blocked={blocked}
        error={error}
        initial={initial}
        inputRef={inputRef}
      />
    </Dialog>
  );
}

interface JoinFormProps extends JoinProps {
  inline?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
}

export function JoinForm({
  onJoin,
  busy,
  blocked = false,
  error,
  initial = '',
  inline = false,
  inputRef,
}: JoinFormProps) {
  const [draft, setDraft] = useState(initial);
  const [submittedCode, setSubmittedCode] = useState(() => normalizeInviteInput(initial));
  const code = normalizeInviteInput(draft);
  const codeId = useId();
  const hintId = codeId + '-hint';
  const errorId = codeId + '-error';
  const validCode = validInviteCode(code);
  // Ответ относится к отправленному коду, даже если пользователь уже ввёл другое приглашение.
  const joinError =
    (code === submittedCode ? error : '') ||
    (blocked ? 'Сервер попросил подождать перед повторным входом.' : '');
  const description = [inline && hintId, joinError && errorId].filter(Boolean).join(' ');

  return (
    <form
      className={'form join-form' + (inline ? ' inline-join' : '')}
      aria-busy={busy}
      onSubmit={submit(() => {
        if (busy || blocked || !validCode) return;
        setSubmittedCode(code);
        onJoin(code);
      })}
    >
      <div className="join-label">
        <label htmlFor={codeId}>Код комнаты</label>
        {inline && <span id={hintId}>6 или 8 символов</span>}
      </div>
      <div className="join-fields">
        <input
          id={codeId}
          ref={inputRef}
          readOnly={busy}
          className="code-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onPaste={(event) => {
            if (busy) return;
            // Сокращаем только полную ссылку из буфера. При вводе сохраняем текст для редактирования.
            const pasted = event.clipboardData.getData('text/plain');
            if (!/^https?:\/\//i.test(pasted.trimStart())) return;
            const invite = normalizeInviteInput(pasted);
            if (!validInviteCode(invite)) return;
            event.preventDefault();
            setDraft(invite);
          }}
          aria-describedby={description || undefined}
          placeholder="Код пиши сюда"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
        />
        {/* Сохраняем фокус на поле или кнопке, пока проверяется приглашение. */}
        <button
          className={'button primary' + (inline ? '' : ' wide')}
          disabled={!validCode}
          aria-disabled={busy || blocked || undefined}
        >
          {!inline && <House size={18} />}
          {busy ? 'Подключаемся…' : inline ? 'Войти' : 'Войти в комнату'}
        </button>
      </div>
      <Notice id={errorId}>{joinError}</Notice>
    </form>
  );
}

interface OptionDialogProps extends FormState {
  feedback?: ReactNode;
  onClose: () => void;
  onAdd: (option: CustomOption, startNew?: boolean) => void;
  needsVerification?: (option: CustomOption) => boolean;
}

export function OptionDialog({
  onClose,
  onAdd,
  busy,
  error,
  needsVerification,
  feedback,
}: OptionDialogProps) {
  const nameInput = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const option = { title: title.trim(), description: description.trim() };
  const titleTooLong = exceedsTextLimit(option.title, OPTION_TITLE_LIMIT);
  const descriptionTooLong = exceedsTextLimit(option.description, OPTION_DESCRIPTION_LIMIT);
  const canSubmit = !busy && Boolean(option.title) && !titleTooLong && !descriptionTooLong;
  const verifying = needsVerification?.(option);
  const submitLabel = verifying ? 'Проверить сохранение' : 'Добавить в колоду';

  return (
    <Dialog title="Свой вариант" onClose={onClose} initialFocus={nameInput}>
      <CloseButton onClose={onClose} disabled={busy} />
      <h2>Свой вариант</h2>
      <form
        className="form"
        aria-busy={busy}
        onSubmit={submit(() => {
          if (canSubmit) onAdd(option);
        })}
      >
        <label>
          Название
          <input
            ref={nameInput}
            disabled={busy}
            required
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            aria-invalid={titleTooLong || undefined}
          />
        </label>
        <label>
          Описание
          <textarea
            disabled={busy}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            aria-invalid={descriptionTooLong || undefined}
            rows={3}
          />
        </label>
        <Notice>
          {titleTooLong
            ? `Название варианта должно содержать до ${OPTION_TITLE_LIMIT} символов.`
            : descriptionTooLong
              ? `Описание должно содержать до ${OPTION_DESCRIPTION_LIMIT} символов.`
              : error}
        </Notice>
        <button className="button primary wide" disabled={!canSubmit}>
          <Plus size={18} /> {busy ? (verifying ? 'Подождите…' : 'Добавляем…') : submitLabel}
        </button>
        {verifying && (
          <>
            <p className="subtle">Первая запись ещё может завершиться и добавить вариант.</p>
            <button
              type="button"
              className="button secondary wide"
              disabled={!canSubmit}
              onClick={() => onAdd(option, true)}
            >
              Добавить отдельный вариант
            </button>
          </>
        )}
      </form>
      {feedback}
    </Dialog>
  );
}
