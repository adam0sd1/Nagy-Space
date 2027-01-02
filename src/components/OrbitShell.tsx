import React from 'react';

/** Shared Nagy-Space orbit shell: same portal world as homepage for inner pages. Visual only. */
export const OrbitShell: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
  <main dir="rtl" className={`ns-orbit relative min-h-[calc(100dvh-4rem)] overflow-x-clip bg-[#050A18] px-4 py-8 text-[#F4F7FF] sm:px-6 sm:py-10 ${className}`}>
    <img src="/islands/observatory.png" alt="" aria-hidden="true" className="ns-orbit-island ns-orbit-island-a" />
    <img src="/islands/portal.png" alt="" aria-hidden="true" className="ns-orbit-island ns-orbit-island-b" />
    <img src="/islands/sigma.png" alt="" aria-hidden="true" className="ns-orbit-island ns-orbit-island-c" />
    <svg aria-hidden="true" className="ns-orbit-path" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M6,88 C30,60 55,78 72,45 S92,18 96,8" fill="none" stroke="#a3e635" strokeWidth=".35" strokeDasharray="1.6 1.4" opacity=".5"/></svg>
    <img src="/scene-user-bg.jpg" alt="" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-[0.32]" />
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#050A18]/55 via-[#050A18]/82 to-[#050A18]" />
    <svg aria-hidden="true" viewBox="0 0 800 800" className="ns-orbit-rings pointer-events-none absolute -top-64 left-1/2 h-[42rem] w-[42rem] -translate-x-1/2 opacity-25">
      <circle cx="400" cy="400" r="190" fill="none" stroke="#38BDF8" strokeWidth="1.5" strokeDasharray="4 10" />
      <circle cx="400" cy="400" r="290" fill="none" stroke="#2E7CF6" strokeWidth="1" strokeDasharray="2 14" />
      <circle cx="590" cy="400" r="5" fill="#FBBF24" />
      <circle cx="400" cy="110" r="4" fill="#38BDF8" />
    </svg>
    <div className="relative z-10">{children}</div>
  </main>
);

export const OrbitKicker: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="ns-orbit-kicker">{children}</span>
);
