import { Component, type ReactNode } from "react";
import { Screen } from "./screen.js";

/** Without this, one mistake in drawing a page leaves nothing on screen at all. */
export class Crash extends Component<{ children: ReactNode }, { crashed: boolean }> {
  override state = { crashed: false };
  static getDerivedStateFromError() {
    return { crashed: true };
  }
  override render() {
    if (!this.state.crashed) return this.props.children;
    return (
      <Screen title="This page stopped working">
        <p>Reload it to go on. Time that was recorded or saved is not affected.</p>
        <button className="primary" onClick={() => location.reload()}>
          Reload
        </button>
      </Screen>
    );
  }
}
