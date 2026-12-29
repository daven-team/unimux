// The page over a frozen screen, where the user cuts and marks the picture. It asks for the picture, draws it and gives the
// finished one back (`window.mc.screen`); the window goes with it. Still empty.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../theme/fonts.css';
import '../theme/tokens.css';

createRoot(document.getElementById('root')!).render(<StrictMode>{null}</StrictMode>);
