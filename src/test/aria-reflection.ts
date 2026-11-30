/** The ARIA attributes the Logs panel sets through their properties, such as `ariaLabel`, by property. */
const ARIA_PROPERTIES: Record<string, string> = {
  role: 'role',
  ariaLabel: 'aria-label',
  ariaPressed: 'aria-pressed',
  ariaExpanded: 'aria-expanded',
  ariaHidden: 'aria-hidden',
  ariaSelected: 'aria-selected',
  ariaCurrent: 'aria-current',
  ariaModal: 'aria-modal',
  ariaHasPopup: 'aria-haspopup',
  ariaSort: 'aria-sort',
  ariaValueNow: 'aria-valuenow',
  ariaValueMin: 'aria-valuemin',
  ariaValueMax: 'aria-valuemax',
  ariaInvalid: 'aria-invalid',
  ariaDisabled: 'aria-disabled',
};

/** Gives a test's element class the ARIA properties, each kept in its attribute as a browser keeps it. */
export function reflectAria(element: { prototype: object }): void {
  for (const [property, name] of Object.entries(ARIA_PROPERTIES)) {
    Object.defineProperty(element.prototype, property, {
      configurable: true,
      get(this: { attributes: Record<string, string> }) {
        return this.attributes[name] ?? null;
      },
      set(this: { attributes: Record<string, string> }, value: string | null) {
        if (value === null) delete this.attributes[name];
        else this.attributes[name] = String(value);
      },
    });
  }
}
