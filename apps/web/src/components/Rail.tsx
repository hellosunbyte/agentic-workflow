import { NavLink, useLocation } from 'react-router';
import { BellIcon, FolderIcon, GearIcon, Logo, NewProjectIcon, StaffIcon } from './icons';
import { ThemeToggle } from './ThemeToggle';
import { TerminalIcon } from './terminal/icons';
import { TERMINAL_DRAWER_ID } from './terminal/TerminalDrawer';

const cls = ({ isActive }: { isActive: boolean }) => (isActive ? 'rail-item active' : 'rail-item');

/**
 * The app rail: a vertical bar on desktop, a bottom tab bar on phones.
 *
 * To add an item, use a NavLink with className={cls} or a `<button className="rail-item">`, holding
 * a 20px icon and a `<span className="rail-tip" aria-hidden="true">Label</span>` (the hover/focus
 * tooltip; give the item an aria-label too). A `<span className="dot" />` marks something waiting.
 * A button shows as active with the `active` class, aria-pressed="true" or aria-expanded="true".
 * Items before the `.spacer` sit at the top, items after it at the bottom.
 */
export function Rail({
  decisionsWaiting,
  terminalOpen = false,
  onToggleTerminal,
}: {
  decisionsWaiting: number;
  terminalOpen?: boolean;
  onToggleTerminal?: () => void;
}) {
  const inStaff = useLocation().pathname.startsWith('/staff');
  return (
    <nav className="rail" aria-label="App">
      <NavLink to="/projects" className="rail-logo" aria-label="Control Room home">
        <Logo />
      </NavLink>
      <NavLink to="/projects" end className={cls} aria-label="All projects">
        <FolderIcon />
        <span className="rail-tip" aria-hidden="true">
          Projects
        </span>
      </NavLink>
      <NavLink to="/new" className={cls} aria-label="New project">
        <NewProjectIcon />
        <span className="rail-tip" aria-hidden="true">
          New project
        </span>
      </NavLink>
      <NavLink to="/staff/members" className={() => cls({ isActive: inStaff })} aria-label="Staff">
        <StaffIcon />
        <span className="rail-tip" aria-hidden="true">
          Staff
        </span>
      </NavLink>
      <NavLink
        to="/decisions"
        className={cls}
        aria-label={decisionsWaiting > 0 ? `Decisions, ${decisionsWaiting} waiting` : 'Decisions'}
      >
        <BellIcon />
        {decisionsWaiting > 0 && <span className="dot" />}
        <span className="rail-tip" aria-hidden="true">
          {decisionsWaiting > 0 ? `Decisions · ${decisionsWaiting} waiting` : 'Decisions'}
        </span>
      </NavLink>
      {onToggleTerminal && (
        <button
          type="button"
          className={`rail-item${terminalOpen ? ' active' : ''}`}
          aria-label="Terminal"
          aria-expanded={terminalOpen}
          aria-controls={terminalOpen ? TERMINAL_DRAWER_ID : undefined}
          aria-keyshortcuts="Control+`"
          onClick={onToggleTerminal}
        >
          <TerminalIcon />
          <span className="rail-tip" aria-hidden="true">
            Terminal · Ctrl+`
          </span>
        </button>
      )}
      <span className="spacer" />
      <ThemeToggle />
      <NavLink to="/settings" className={cls} aria-label="Settings">
        <GearIcon />
        <span className="rail-tip" aria-hidden="true">
          Settings
        </span>
      </NavLink>
    </nav>
  );
}
