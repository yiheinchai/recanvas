import { useActionState, useId, useState } from 'react';
import { useFormStatus } from 'react-dom';

/** Controlled fields, checked in React. */
function Booking() {
  const [form, setForm] = useState({ name: '', email: '', nights: 2, room: 'double', breakfast: true, view: 'garden', notes: '' });
  const [sent, setSent] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm(f => ({ ...f, [k]: v }));
  const emailWrong = touched && !/^\S+@\S+\.\S+$/.test(form.email);
  return (
    <form noValidate onSubmit={e => { e.preventDefault(); setTouched(true); if (/^\S+@\S+\.\S+$/.test(form.email)) setSent(JSON.stringify(form, null, 2)); }} onReset={() => setSent(null)} aria-label="Booking">
      <div className="two">
        <div className="field"><label htmlFor="name">Name</label><input id="name" autoComplete="name" value={form.name} onChange={e => set('name', e.target.value.toUpperCase())} placeholder="As on your passport" /></div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" value={form.email} onChange={e => set('email', e.target.value)} onBlur={() => setTouched(true)} aria-invalid={emailWrong} />
          {emailWrong && <p className="error" role="alert">Enter an email address.</p>}
        </div>
        <div className="field"><label htmlFor="room">Room</label><select id="room" value={form.room} onChange={e => set('room', e.target.value)}><option value="single">Single</option><option value="double">Double</option><option value="family">Family</option></select></div>
        <div className="field"><label htmlFor="nights">Nights: {form.nights}</label><input id="nights" type="range" min={1} max={14} value={form.nights} onChange={e => set('nights', +e.target.value)} /></div>
      </div>
      <fieldset>
        <legend>View</legend>
        {['garden', 'street', 'sea'].map(v => <label key={v} className="check"><input type="radio" name="view" value={v} checked={form.view === v} onChange={() => set('view', v)} /> {v[0].toUpperCase() + v.slice(1)}</label>)}
      </fieldset>
      <label className="check"><input type="checkbox" checked={form.breakfast} onChange={e => set('breakfast', e.target.checked)} /> Breakfast</label>
      <div className="field"><label htmlFor="notes">Notes</label><textarea id="notes" rows={3} maxLength={120} value={form.notes} onChange={e => set('notes', e.target.value)} /><p className="hint">{120 - form.notes.length} characters left</p></div>
      <div className="actions"><button>Book</button><button type="button" className="plain" onClick={() => setForm(f => ({ ...f, name: '', email: '', notes: '' }))}>Clear</button></div>
      {sent && <pre data-testid="sent">{sent}</pre>}
    </form>
  );
}

function SendButton() { const { pending } = useFormStatus(); return <button disabled={pending}>{pending ? 'Sending…' : 'Send'}</button>; }

/** Uncontrolled fields, checked by the browser's own rules and sent with a form action. */
function Feedback() {
  const id = useId();
  const [message, action] = useActionState(async (_: string | null, d: FormData) => {
    await new Promise(r => setTimeout(r, 300));
    return `Thanks, ${d.get('who')}. You gave ${d.get('score')} out of 5${d.getAll('about').length ? ` for ${d.getAll('about').join(' and ')}` : ''}.`;
  }, null);
  return (
    <form action={action} aria-label="Feedback">
      <div className="two">
        <div className="field"><label htmlFor={`${id}w`}>Who are you?</label><input id={`${id}w`} name="who" required minLength={2} /></div>
        <div className="field"><label htmlFor={`${id}s`}>Score</label><input id={`${id}s`} name="score" type="number" min={1} max={5} defaultValue={4} required /></div>
      </div>
      <fieldset>
        <legend>What was good?</legend>
        {['food', 'staff', 'beds'].map(v => <label key={v} className="check"><input type="checkbox" name="about" value={v} /> {v}</label>)}
        <label className="check"><input type="checkbox" name="about" value="pool" disabled /> pool (closed)</label>
      </fieldset>
      <div className="actions"><SendButton /><button type="reset" className="plain">Reset</button></div>
      {message && <p role="status">{message}</p>}
    </form>
  );
}

export function App() {
  return <main><h1>Hotel desk</h1><p className="hint">Controlled and uncontrolled fields of every common type.</p><Booking /><Feedback /></main>;
}
