const test=require('node:test');
const assert=require('node:assert/strict');
const {collect,weekKeys,monthKeys,shiftMonth,dateFromKey}=require('../../deadline-view-v1.js');
const task=(id,deadline,overrides={})=>({id,title:id,deadline,status:'open',remainingMinutes:30,...overrides});

test('only explicit deadlines on unfinished tasks, no fallback to dates or recurrence',()=>{
  const r=collect([
    task('range','',{mode:'range',endDate:'2026-12-06'}),
    task('fixed','',{mode:'fixed',startDate:'2026-12-05'}),
    task('explicit','2026-12-06',{endDate:'2026-12-05'}),
    task('today','2026-12-04T00:00'),
    task('closed','2026-12-05',{status:'done'}),
    task('no-work','2026-12-05',{remainingMinutes:0}),
    task('past','2026-11-01T22:30'),
    task('recurring-no-deadline','',{recurrence:'weekly',weekdays:[2],startDate:'2026-12-05'}),
    task('recurring-complete','2026-12-04',{recurrence:'daily',completionDates:['2026-12-04']}),
    task('recurring-open','2026-12-05',{recurrence:'daily',completionDates:['2026-12-04']})
  ],'2026-12-04');
  assert.deepEqual([...r.days.keys()],['2026-11-01','2026-12-04','2026-12-05','2026-12-06']);
  assert.deepEqual([...r.days.values()].flat().map(row=>row.id),['past','today','recurring-open','explicit']);
  assert.deepEqual(r.overdue.map(row=>row.id),['past']);
});
test('timestamps sorted within a day; malformed dates and times dropped',()=>{
  const r=collect([
    task('late','2026-12-07T18:30'),task('early','2026-12-07T08:00'),task('no-time','2026-12-07'),
    task('bad-date','2026-02-30T10:00'),task('bad-time','2026-12-07T30:00'),task('bad-number',123)
  ],'2026-12-04');
  assert.deepEqual(r.days.get('2026-12-07').map(row=>row.id),['no-time','early','late']);
  assert.equal(r.days.size,1);
});
test('week starts Monday and keeps contiguous dates across year and DST boundaries',()=>{
  assert.deepEqual(weekKeys('2027-01-01'),['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-01','2027-01-02','2027-01-03']);
  assert.deepEqual(weekKeys('2026-03-08'),['2026-03-02','2026-03-03','2026-03-04','2026-03-05','2026-03-06','2026-03-07','2026-03-08']);
});
test('month rendering has full Monday–Sunday rows including leap dates',()=>{
  const days=monthKeys('2028-02-29');
  assert.equal(days.length,35);
  assert.equal(days[0],'2028-01-31');
  assert.equal(days.at(-1),'2028-03-05');
  assert(days.includes('2028-02-29'));
  assert.equal(dateFromKey('2027-02-29'),null);
  assert.equal(monthKeys('2026-08-01').length,42);
});
test('month switching clamps the selected day at February and crosses years',()=>{
  assert.equal(shiftMonth('2028-01-31',1),'2028-02-29');
  assert.equal(shiftMonth('2027-03-31',-1),'2027-02-28');
  assert.equal(shiftMonth('2026-12-22',1),'2027-01-22');
});
