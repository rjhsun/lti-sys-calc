/** Chooses what an s-plane plot shows. Wide windows get buttons. Small ones get one menu with the same choices. */

export interface Choice<Value extends string> { value: Value; name: string; title?: string }

export interface ViewToolsOptions<Angle extends string> {
  /** What the choices belong to, for screen readers. */
  label: string;
  /** The view in 3D. The other view is always the map. */
  space: { name: string; title: string };
  mapTitle: string;
  /** The first angle is the one that the 3D view starts with. */
  angles: readonly Choice<Angle>[];
  onView: (inSpace: boolean) => void;
  onAngle: (angle: Angle) => void;
}

export interface ViewTools<Angle extends string> {
  /** A drag can turn the view to an angle without a name, which is null. */
  show(inSpace: boolean, angle: Angle | null): void;
  /** The space that the buttons for the angle take from the lower left corner. */
  corner(): { width: number; height: number };
}

const turned = 'turned';

function segments(label: string, choices: readonly Choice<string>[], onPick: (value: string) => void) {
  const group = document.createElement('div');
  group.className = 'segments';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  const buttons = choices.map(({ value, name, title }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.value = value;
    button.textContent = name;
    if (title) button.title = title;
    button.addEventListener('click', () => onPick(value));
    return button;
  });
  group.append(...buttons);
  return { group, press(value: string | null) { for (const button of buttons) button.setAttribute('aria-pressed', String(button.value === value)); } };
}

export function mountViewTools<Angle extends string>(host: HTMLElement, options: ViewToolsOptions<Angle>): ViewTools<Angle> {
  const { label, space, mapTitle, angles, onView, onAngle } = options;
  const bar = document.createElement('div');
  bar.className = 'view-tools';
  const views = segments(label, [{ value: 'map', name: 'Map', title: mapTitle }, { value: 'space', ...space }], (value) => onView(value === 'space'));
  const turns = segments('Viewing angle of the ' + space.name.toLowerCase(), angles, (value) => onAngle(value as Angle));
  turns.group.classList.add('view-angles');

  const menu = document.createElement('select');
  menu.className = 'view-menu';
  menu.setAttribute('aria-label', label);
  const free = new Option(space.name + ', turned', turned);
  // This is no choice. It only names what a drag has made.
  free.hidden = free.disabled = true;
  menu.append(new Option('Map', 'map'), ...angles.map(({ value, name }, i) => new Option(i ? space.name + ', ' + name.toLowerCase() : space.name, value)), free);
  menu.addEventListener('change', () => {
    const { value } = menu;
    onView(value !== 'map');
    if (value !== 'map') onAngle(value as Angle);
  });

  bar.append(views.group, menu);
  host.append(bar, turns.group);
  return {
    show(inSpace, angle) {
      views.press(inSpace ? 'space' : 'map');
      turns.press(angle);
      turns.group.hidden = !inSpace;
      menu.value = inSpace ? angle ?? turned : 'map';
    },
    corner() {
      const { offsetLeft, offsetWidth, offsetHeight } = turns.group;
      return offsetWidth ? { width: 2 * offsetLeft + offsetWidth, height: 2 * offsetLeft + offsetHeight } : { width: 0, height: 0 };
    },
  };
}
