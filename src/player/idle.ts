export const IDLE_HIDE_MS = 7000;

export interface PlayerIdleState {
  playing: boolean;
  empty: boolean;
  hasSource: boolean;
}

export function shouldAutoHidePlayerUi(state: PlayerIdleState): boolean {
  return state.playing && !state.empty && state.hasSource;
}
