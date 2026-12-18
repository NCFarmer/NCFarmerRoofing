import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { api, qs } from '../api';
import type { BoardJob } from '../types';
import { LEAD_SOURCES, LEAD_SOURCE_LABELS, STAGES, STAGE_LABELS, type Stage } from '../../../shared/constants';
import { useAssignable, useMoveStage, useStormTags } from '../hooks';
import { useSession } from '../session';
import { daysLabel, fmtMoney } from '../format';
import { StageSelect } from '../components/StageSelect';
import { Badge, Button, ErrorBox, Segmented, Spinner, cx, inputNarrow } from '../components/ui';
import { useUpdateParams } from '../useUpdateParams';

// Where the board was scrolled to (which stage column, and how far down), kept for this browser tab so that
// opening a job and coming Back lands on the same stage instead of the first column.
const SCROLL_KEY = 'board-scroll';
type SavedScroll = { left: number; top: number };
function readScroll(): SavedScroll | null {
  try {
    return JSON.parse(sessionStorage.getItem(SCROLL_KEY) ?? 'null') as SavedScroll | null;
  } catch {
    return null;
  }
}

const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

function CardBody({ job, onStage, dragging }: { job: BoardJob; onStage?: (s: Stage) => void; dragging?: boolean }) {
  return (
    <div className={cx('rounded-xl border border-slate-200 bg-white p-3 shadow-sm', dragging && 'rotate-1 shadow-lg ring-2 ring-brand-500')}>
      <div className="flex items-baseline gap-2">
        <span className="font-semibold text-slate-900">{job.homeownerName}</span>
        {/* Only needed when the homeowner has more than one job, to tell the cards apart. */}
        {job.contactJobCount > 1 && <span className="text-xs font-medium text-slate-500">Job #{job.id}</span>}
        {job.totalValueCents !== null && <span className="ml-auto text-sm font-semibold text-slate-700">{fmtMoney(job.totalValueCents)}</span>}
      </div>
      <div className="mt-0.5 text-sm text-slate-600">{job.address}</div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
        <span>{job.repName}</span>
        <span aria-hidden>·</span>
        <span data-testid="days-in-stage">{daysLabel(job.stageEnteredAt)}</span>
        {job.deniedAction === 'appeal' && job.stage === 'denied' && <Badge tone="amber">Appealing</Badge>}
        {job.stormTag && <Badge tone="blue">{job.stormTag}</Badge>}
        {job.openIssues > 0 && <Badge tone="red">⚠ {job.openIssues === 1 ? '1 open issue' : `${job.openIssues} open issues`}</Badge>}
      </div>
      {onStage && (
        <div className="mt-2">
          <StageSelect compact value={job.stage} onChange={onStage} disabled={!job.canMove} label={`Stage for ${job.homeownerName}`} />
        </div>
      )}
    </div>
  );
}

function DraggableCard({ job, onStage, onOpen }: { job: BoardJob; onStage: (s: Stage) => void; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: job.id, disabled: !job.canMove, data: { job } });
  return (
    <li
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      aria-roledescription="Draggable job card"
      aria-label={`${job.homeownerName}, ${job.address}`}
      data-testid="job-card"
      data-job-id={job.id}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen();
      }}
      className={cx('cursor-pointer touch-manipulation select-none', isDragging && 'opacity-40')}
    >
      <CardBody job={job} onStage={onStage} />
    </li>
  );
}

function Column({ stage, jobs, onStage, onOpen }: { stage: Stage; jobs: BoardJob[]; onStage: (j: BoardJob, s: Stage) => void; onOpen: (j: BoardJob) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const side = stage === 'closed_no_damage' || stage === 'denied' || stage === 'closed_lost';
  return (
    <section
      ref={setNodeRef}
      aria-label={`${STAGE_LABELS[stage]} column`}
      data-testid={`column-${stage}`}
      className={cx(
        // An empty stage takes a narrow strip, so a phone isn't a screen of nothing between the stages that have jobs.
        'flex shrink-0 snap-start flex-col rounded-2xl p-2',
        jobs.length ? 'w-[85vw] max-w-[22rem] sm:w-72' : 'w-36',
        side ? 'bg-slate-200/70' : 'bg-slate-100',
        isOver && 'ring-2 ring-brand-500',
      )}
    >
      <h2 className="flex items-start justify-between gap-1 px-1.5 pb-2 pt-1 text-sm font-semibold text-slate-700">
        <span>{STAGE_LABELS[stage]}</span>
        <span data-testid="column-count" className="rounded-full bg-white px-2 py-0.5 text-xs text-slate-600">
          {jobs.length}
        </span>
      </h2>
      <ul className="flex min-h-24 flex-1 flex-col gap-2">
        {jobs.map((j) => (
          <DraggableCard key={j.id} job={j} onStage={(s) => onStage(j, s)} onOpen={() => onOpen(j)} />
        ))}
      </ul>
    </section>
  );
}

export function BoardPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const view = params.get('view') === 'list' ? 'list' : 'board';
  // Owners and office open the board on their own jobs; "All reps" (rep=all) shows everyone's.
  const repParam = params.get('rep') ?? (user.role === 'crew' ? 'all' : String(user.id));
  const filters = { rep: repParam === 'all' ? '' : repParam, storm: params.get('storm') ?? '', source: params.get('source') ?? '' };
  const jobs = useQuery({ queryKey: ['jobs', filters], queryFn: () => api.get<BoardJob[]>(`/api/jobs${qs(filters)}`) });
  const reps = useAssignable();
  const stormTags = useStormTags();
  const move = useMoveStage();
  const [activeJob, setActiveJob] = useState<BoardJob | null>(null);
  const justDragged = useRef(0);
  const columnsRef = useRef<HTMLDivElement>(null);
  const restored = useRef(false);

  const saveScroll = () => {
    if (!restored.current) return;
    const left = columnsRef.current?.scrollLeft ?? readScroll()?.left ?? 0;
    sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ left, top: window.scrollY }));
  };
  // Put the board back where it was once the cards are on screen.
  useLayoutEffect(() => {
    if (restored.current || !jobs.data) return;
    restored.current = true;
    const saved = readScroll();
    if (!saved) return;
    if (columnsRef.current) columnsRef.current.scrollLeft = saved.left;
    window.scrollTo(0, saved.top);
  }, [jobs.data]);
  useEffect(() => {
    window.addEventListener('scroll', saveScroll, { passive: true });
    return () => window.removeEventListener('scroll', saveScroll);
  });

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
  );

  const byStage = useMemo(() => {
    const m = new Map<Stage, BoardJob[]>(STAGES.map((s) => [s, []]));
    for (const j of jobs.data ?? []) m.get(j.stage)?.push(j);
    // Most recently moved into the stage at the top (a card just dropped in a column goes first).
    for (const list of m.values()) list.sort((a, b) => b.stageEnteredAt.localeCompare(a.stageEnteredAt) || b.id - a.id);
    return m;
  }, [jobs.data]);

  const openIssues = (jobs.data ?? []).reduce((n, j) => n + j.openIssues, 0);

  const updateParams = useUpdateParams();
  const setParam = (k: string, v: string) => updateParams({ [k]: v });
  const anyFilter = !!(params.get('rep') || filters.storm || filters.source);

  const onStage = (j: BoardJob, s: Stage) => move.mutate({ jobId: j.id, stage: s });
  const onOpen = (j: BoardJob) => {
    if (Date.now() - justDragged.current < 300) return;
    navigate(`/jobs/${j.id}`);
  };
  const onDragStart = (e: DragStartEvent) => setActiveJob((e.active.data.current as { job: BoardJob }).job);
  const onDragEnd = (e: DragEndEvent) => {
    justDragged.current = Date.now();
    setActiveJob(null);
    const job = (e.active.data.current as { job: BoardJob }).job;
    const to = e.over?.id as Stage | undefined;
    if (to && to !== job.stage) move.mutate({ jobId: job.id, stage: to });
  };

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-2 px-4 pb-2 pt-4">
        <h1 className="mr-auto text-xl font-semibold">Board</h1>
        {openIssues > 0 && (
          <Link to="/attention" data-testid="attention-link" className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-sm font-medium text-red-800 hover:bg-red-100">
            ⚠ {openIssues} need{openIssues === 1 ? 's' : ''} attention
          </Link>
        )}
        <Segmented
          label="View"
          value={view}
          onChange={(v) => setParam('view', v === 'list' ? 'list' : '')}
          options={[
            { value: 'board', label: 'Board' },
            { value: 'list', label: 'List' },
          ]}
        />
        {user.role !== 'crew' && (
          <Link to="/contacts/new" className="inline-flex items-center rounded-lg bg-brand-800 px-3.5 py-2 text-sm font-medium text-white hover:bg-brand-900">
            + New lead
          </Link>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2 px-4 pb-3" role="group" aria-label="Board filters">
        {user.role !== 'rep' && (
        <select aria-label="Filter by rep" className={cx(inputNarrow, 'w-auto py-1.5')} value={repParam} onChange={(e) => setParam('rep', e.target.value === String(user.id) ? '' : e.target.value)}>
          <option value="all">All reps</option>
          {reps.data?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        )}
        <select aria-label="Filter by storm tag" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.storm} onChange={(e) => setParam('storm', e.target.value)}>
          <option value="">All storm tags</option>
          {stormTags.data?.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select aria-label="Filter by lead source" className={cx(inputNarrow, 'w-auto py-1.5')} value={filters.source} onChange={(e) => setParam('source', e.target.value)}>
          <option value="">All lead sources</option>
          {LEAD_SOURCES.map((s) => (
            <option key={s} value={s}>
              {LEAD_SOURCE_LABELS[s]}
            </option>
          ))}
        </select>
        {anyFilter && (
          <Button
            small
            variant="ghost"
            onClick={() => updateParams({ rep: null, storm: null, source: null })}
          >
            Clear
          </Button>
        )}
      </div>

      {jobs.isLoading && <Spinner />}
      {jobs.error && <ErrorBox error={jobs.error} />}

      {jobs.data && view === 'board' && (
        <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActiveJob(null)}>
          <div
            data-testid="board-columns"
            ref={columnsRef}
            onScroll={saveScroll}
            className={cx('scrollbar-thin flex gap-3 overflow-x-auto px-4 pb-4', !activeJob && 'snap-x snap-mandatory scroll-px-4')}
          >
            {STAGES.map((s) => (
              <Column key={s} stage={s} jobs={byStage.get(s) ?? []} onStage={onStage} onOpen={onOpen} />
            ))}
          </div>
          <DragOverlay>{activeJob ? <CardBody job={activeJob} dragging /> : null}</DragOverlay>
        </DndContext>
      )}

      {jobs.data && view === 'list' && (
        <div className="flex flex-col gap-4 px-4 pb-4" data-testid="board-list">
          {STAGES.map((s) => {
            const list = byStage.get(s) ?? [];
            return (
              <section key={s} aria-label={`${STAGE_LABELS[s]} group`}>
                <h2 className="mb-1.5 flex items-center gap-2 text-sm font-semibold text-slate-700">
                  {STAGE_LABELS[s]}
                  <span data-testid="group-count" className="rounded-full bg-slate-200 px-2 py-0.5 text-xs">
                    {list.length}
                  </span>
                </h2>
                {list.length > 0 && (
                  <ul className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
                    {list.map((j) => (
                      <li key={j.id} data-testid="list-row" className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                        <button type="button" onClick={() => navigate(`/jobs/${j.id}`)} className="min-w-0 flex-1 text-left">
                          <div className="font-semibold">{j.homeownerName}</div>
                          <div className="text-sm text-slate-600">{j.address}</div>
                          <div className="text-xs text-slate-500">
                            {j.repName} · {daysLabel(j.stageEnteredAt)}
                          </div>
                        </button>
                        <div className="sm:w-60">
                          <StageSelect compact value={j.stage} onChange={(st) => onStage(j, st)} disabled={!j.canMove} label={`Stage for ${j.homeownerName}`} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
