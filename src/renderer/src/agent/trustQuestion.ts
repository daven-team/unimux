import { create } from 'zustand';

/** Whether the user is being asked: until they answer, the message is only in this window. */
export const useTrustQuestion = create(() => ({ isOpen: false }));
