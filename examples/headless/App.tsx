import { useState } from 'react';
import { Accordion, Checkbox, Dialog, DropdownMenu, Popover, Select, Slider, Switch, Tabs, Tooltip } from 'radix-ui';
import { Combobox, ComboboxInput, ComboboxOption, ComboboxOptions, Disclosure, DisclosureButton, DisclosurePanel, Listbox, ListboxButton, ListboxOption, ListboxOptions } from '@headlessui/react';

const FRUIT = ['Apple', 'Apricot', 'Banana', 'Blackberry', 'Cherry', 'Damson', 'Elderberry', 'Fig'];

export function App() {
  const [log, setLog] = useState('nothing yet');
  const [size, setSize] = useState('medium');
  const [volume, setVolume] = useState([40]);
  const [fruit, setFruit] = useState<string | null>('Cherry');
  const [query, setQuery] = useState('');
  const [mood, setMood] = useState('Calm');
  return (
    <Tooltip.Provider delayDuration={100}>
      <main>
        <h1>Headless components</h1>
        <p role="status">Last action: {log}</p>
        <section>
          <h2>Radix UI: overlays</h2>
          <div className="row">
            <Dialog.Root>
              <Dialog.Trigger className="btn">Dialog</Dialog.Trigger>
              <Dialog.Portal>
                <Dialog.Overlay className="overlay" />
                <Dialog.Content className="dialog">
                  <Dialog.Title style={{ marginTop: 0 }}>Edit profile</Dialog.Title>
                  <Dialog.Description>Nothing here is saved.</Dialog.Description>
                  <label>Display name<input defaultValue="Sam" /></label>
                  <Dialog.Close className="btn" onClick={() => setLog('dialog saved')}>Save</Dialog.Close>
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger className="btn">Menu</DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="pop" sideOffset={6} align="start">
                  <DropdownMenu.Item className="item" onSelect={() => setLog('new tab')}>New tab <span>⌘T</span></DropdownMenu.Item>
                  <DropdownMenu.Item className="item" onSelect={() => setLog('new window')}>New window <span>⌘N</span></DropdownMenu.Item>
                  <DropdownMenu.Item className="item" disabled>Private window</DropdownMenu.Item>
                  <DropdownMenu.Separator className="sep" />
                  <DropdownMenu.Item className="item" onSelect={() => setLog('closed')}>Close</DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <Popover.Root>
              <Popover.Trigger className="btn">Popover</Popover.Trigger>
              <Popover.Portal><Popover.Content className="pop" sideOffset={6}><p>Placed by Floating UI.</p></Popover.Content></Popover.Portal>
            </Popover.Root>
            <Tooltip.Root>
              <Tooltip.Trigger className="btn">Tooltip</Tooltip.Trigger>
              <Tooltip.Portal><Tooltip.Content className="tip" sideOffset={6}>A short hint<Tooltip.Arrow className="arrow" /></Tooltip.Content></Tooltip.Portal>
            </Tooltip.Root>
            <Select.Root value={size} onValueChange={v => { setSize(v); setLog(`size ${v}`); }}>
              <Select.Trigger className="btn" aria-label="Size"><Select.Value /> <Select.Icon /></Select.Trigger>
              <Select.Portal>
                <Select.Content className="pop" position="popper" sideOffset={6}>
                  <Select.Viewport>{['small', 'medium', 'large'].map(v => <Select.Item key={v} value={v} className="item"><Select.ItemText>{v}</Select.ItemText><Select.ItemIndicator>✓</Select.ItemIndicator></Select.Item>)}</Select.Viewport>
                </Select.Content>
              </Select.Portal>
            </Select.Root>
          </div>
        </section>
        <section>
          <h2>Radix UI: controls</h2>
          <div className="row">
            <Switch.Root className="switch" aria-label="Wi-Fi" onCheckedChange={v => setLog(`wi-fi ${v ? 'on' : 'off'}`)}><Switch.Thumb className="knob" /></Switch.Root>
            <Checkbox.Root className="btn" aria-label="Accept" onCheckedChange={v => setLog(`accept ${v}`)}><Checkbox.Indicator>✓</Checkbox.Indicator>Accept</Checkbox.Root>
            <Slider.Root className="slider" value={volume} onValueChange={setVolume} aria-label="Volume"><Slider.Track className="track"><Slider.Range className="range" /></Slider.Track><Slider.Thumb className="handle" aria-label="Volume" /></Slider.Root>
            <output data-testid="volume">{volume[0]}</output>
          </div>
          <Tabs.Root defaultValue="one" style={{ marginTop: 16 }}>
            <Tabs.List className="tabs">{['one', 'two', 'three'].map(t => <Tabs.Trigger key={t} value={t} className="tab">Tab {t}</Tabs.Trigger>)}</Tabs.List>
            {['one', 'two', 'three'].map(t => <Tabs.Content key={t} value={t} className="panel">Contents of tab {t}.</Tabs.Content>)}
          </Tabs.Root>
          <Accordion.Root type="single" collapsible className="accordion" style={{ marginTop: 16 }}>
            {['Delivery', 'Returns'].map(t => <Accordion.Item key={t} value={t}><Accordion.Header><Accordion.Trigger className="trigger">{t}<span aria-hidden>+</span></Accordion.Trigger></Accordion.Header><Accordion.Content className="answer"><p>{t} are free this month.</p></Accordion.Content></Accordion.Item>)}
          </Accordion.Root>
        </section>
        <section>
          <h2>Headless UI</h2>
          <div className="row">
            <Combobox value={fruit} onChange={v => { setFruit(v); setLog(`fruit ${v}`); }} onClose={() => setQuery('')}>
              <ComboboxInput className="combo" aria-label="Fruit" displayValue={(f: string | null) => f ?? ''} onChange={e => setQuery(e.target.value)} />
              <ComboboxOptions anchor="bottom start" className="pop">{FRUIT.filter(f => f.toLowerCase().includes(query.toLowerCase())).map(f => <ComboboxOption key={f} value={f} className="item">{f}</ComboboxOption>)}</ComboboxOptions>
            </Combobox>
            <Listbox value={mood} onChange={v => { setMood(v); setLog(`mood ${v}`); }}>
              <ListboxButton className="btn">{mood}</ListboxButton>
              <ListboxOptions anchor="bottom" className="pop">{['Calm', 'Busy', 'Sleepy'].map(m => <ListboxOption key={m} value={m} className="item">{m}</ListboxOption>)}</ListboxOptions>
            </Listbox>
          </div>
          <Disclosure><DisclosureButton className="btn" style={{ marginTop: 12 }}>More</DisclosureButton><DisclosurePanel>There is nothing more.</DisclosurePanel></Disclosure>
        </section>
      </main>
    </Tooltip.Provider>
  );
}
