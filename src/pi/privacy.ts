import { type Component, Container, type Focusable, getKeybindings, Spacer, Text, TruncatedText } from "@earendil-works/pi-tui";
import { DynamicBorder, keyText } from "@earendil-works/pi-coding-agent";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { privacyChoices, type PrivacyChoice } from "./account.js";
export interface CustomUi {
    custom<T>(factory: (tui: unknown, theme: Theme, keybindings: unknown, done: (result: T) => void) => Component | Promise<Component>, options?: {
        overlay?: boolean;
    }): Promise<T>;
}
interface PickerModel {
    choices: PrivacyChoice[];
    currentIndex: number;
}
function buildModel(currentOptOut: boolean): PickerModel {
    const choices = privacyChoices(currentOptOut);
    const currentIndex = choices.findIndex((c) => c.optOut === currentOptOut);
    return { choices, currentIndex: currentIndex < 0 ? 0 : currentIndex };
}
class PrivacyPickerComponent extends Container implements Focusable {
    private readonly model: PickerModel;
    private readonly theme: Theme;
    private readonly done: (result: boolean | undefined) => void;
    private readonly list: Container;
    private selectedIndex: number;
    private _focused = false;
    constructor(theme: Theme, model: PickerModel, done: (result: boolean | undefined) => void) {
        super();
        this.theme = theme;
        this.model = model;
        this.done = done;
        this.selectedIndex = model.currentIndex;
        this.addChild(new DynamicBorder());
        this.addChild(new Spacer(1));
        this.addChild(new TruncatedText(this.theme.fg("accent", this.theme.bold("Coding data privacy")), 1, 0));
        this.addChild(new Spacer(1));
        this.list = new Container();
        this.addChild(this.list);
        this.addChild(new Spacer(1));
        this.addChild(new Text(this.renderHint(), 1, 0));
        this.addChild(new Spacer(1));
        this.addChild(new DynamicBorder());
        this.renderList();
    }
    get focused(): boolean {
        return this._focused;
    }
    set focused(value: boolean) {
        this._focused = value;
    }
    private renderHint(): string {
        const hint = (key: string, desc: string) => this.theme.fg("dim", key) + this.theme.fg("muted", ` ${desc}`);
        return [
            hint("↑↓", "navigate"),
            hint(keyText("tui.select.confirm"), "select"),
            hint(keyText("tui.select.cancel"), "cancel"),
        ].join("  ");
    }
    private renderList(): void {
        this.list.clear();
        for (let i = 0; i < this.model.choices.length; i++) {
            const choice = this.model.choices[i]!;
            const focused = i === this.selectedIndex;
            const cursor = focused ? this.theme.fg("accent", "→ ") : "  ";
            const status = choice.current
                ? this.theme.fg("success", " ✓ current")
                : this.theme.fg("muted", " • ");
            this.list.addChild(new TruncatedText(`${cursor}${this.theme.fg("text", choice.label)}${status}`, 1, 0));
        }
    }
    handleInput(data: string): void {
        const kb = getKeybindings();
        if (kb.matches(data, "tui.select.up")) {
            this.selectedIndex = Math.max(0, this.selectedIndex - 1);
            this.renderList();
        }
        else if (kb.matches(data, "tui.select.down")) {
            this.selectedIndex = Math.min(this.model.choices.length - 1, this.selectedIndex + 1);
            this.renderList();
        }
        else if (kb.matches(data, "tui.select.confirm")) {
            const picked = this.model.choices[this.selectedIndex];
            this.done(picked?.optOut);
        }
        else if (kb.matches(data, "tui.select.cancel")) {
            this.done(undefined);
        }
    }
}
export async function runPrivacyPicker(ui: CustomUi, currentOptOut: boolean): Promise<boolean | undefined> {
    const model = buildModel(currentOptOut);
    return ui.custom<boolean | undefined>((_tui, theme, _kb, done) => new PrivacyPickerComponent(theme, model, done), { overlay: false });
}
