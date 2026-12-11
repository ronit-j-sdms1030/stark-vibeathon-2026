import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AccountGate } from './auth/AccountGate';
import PublicBooking from './customer/PublicBooking';
import './styles.css';

const path = window.location.pathname.replace(/\/+$/, '') || '/';
const page = path === '/reserve' ? <PublicBooking />
  : path === '/admin' || path === '/admin/login' ? <AccountGate><App /></AccountGate>
  : <main style={{padding:'15vh 8%',textAlign:'center'}}><h1>This table isn’t on the plan.</h1><p style={{margin:'20px 0'}}>We couldn’t find that page.</p><a href="/">Back to SeatFlow →</a></main>;
createRoot(document.getElementById('root')!).render(<StrictMode>{page}</StrictMode>);
