import React from 'react';
import ReactDOM from 'react-dom/client';
// Inter is bundled with the app (no Google Fonts), so it looks the same with no internet.
import '@fontsource/inter/latin-300.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import './lib/timezone'; // times on screen in the office timezone
import App from './App';

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);
