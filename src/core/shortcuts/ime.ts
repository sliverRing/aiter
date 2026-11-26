export interface ImeKeyEventLike {
  isComposing?: boolean | undefined;
  keyCode?: number | undefined;
  nativeEvent?:
    | {
        isComposing?: boolean | undefined;
        keyCode?: number | undefined;
      }
    | undefined;
}

export function isImeComposing(event: ImeKeyEventLike): boolean {
  return Boolean(
    event.nativeEvent?.isComposing ||
      event.isComposing ||
      event.nativeEvent?.keyCode === 229 ||
      event.keyCode === 229,
  );
}
