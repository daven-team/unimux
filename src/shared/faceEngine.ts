/** The engine of the faces with what we add to it: for the one that is alive (loaded only for it) and for the script that draws the pictures. */
import { defineState } from '@meowsora/bloub-core';
import { SLEEP, type MOOD_LOOKS } from './faceLooks';
import type { FaceMood } from './agentFaces';

export { mountAvatar } from '@meowsora/bloub-core/player';

type State = (typeof MOOD_LOOKS)[FaceMood]['state'];

/** Asleep as the engine has it, but upright and with its face in the middle: its own leans over and looks aside. */
const upright = defineState({
  name: 'sleep',
  duration: SLEEP.seconds,
  enter: SLEEP.enter,
  allowActions: false,
  pose(_, frame) {
    frame.gap = SLEEP.gap;
    frame.eye('both', SLEEP.lids);
    frame.aim({ yaw: 0, pitch: 0, roll: 0 });
    frame.move({ squash: SLEEP.squash - SLEEP.breath * frame.wave(), ground: 1 });
  },
});

export const stateOf = (state: State) => (state === 'sleep' ? upright : state);
