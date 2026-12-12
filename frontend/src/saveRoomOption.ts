import type { CustomOption } from './roomPaths';
import { createWriteVerifier } from './verifyWrite';

type ListedOption = CustomOption & { id: string };

export interface SaveOptions {
  signal?: AbortSignal;
  startNew?: boolean;
}

export function createOptionSaver<Saved>(add: (roomId: string, option: CustomOption) => Promise<Saved>) {
  const verifier = createWriteVerifier({
    found:
      'В списке есть такой же вариант. Подтверждение записи не получено. Закройте форму, чтобы проверить список.',
    missing: 'Варианта пока нет в списке. Проверьте позже: первая запись ещё может завершиться.',
    unavailable: 'Не удалось проверить список вариантов. Попробуйте проверить позже.',
  });

  function optionKey(roomId: string, option: CustomOption) {
    return JSON.stringify([roomId, option.title, option.description]);
  }

  return {
    save(
      roomId: string,
      option: CustomOption,
      {
        signal,
        startNew,
        readOptions,
        addOption = add,
      }: SaveOptions & { readOptions: () => Promise<ListedOption[]>; addOption?: typeof add },
    ) {
      return verifier.submit({
        scope: roomId,
        key: optionKey(roomId, option),
        signal,
        startNew,
        write: () => addOption(roomId, option),
        findMatch: async () =>
          (await readOptions()).some(
            ({ title, description }) => title === option.title && description === option.description,
          ),
      });
    },
    needsVerification: (roomId: string, option: CustomOption) =>
      verifier.needsVerification(optionKey(roomId, option)),
  };
}
