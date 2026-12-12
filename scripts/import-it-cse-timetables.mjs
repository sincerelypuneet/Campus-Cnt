import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import db from '../backend/db.js';

const NOW_ISO = new Date().toISOString();
const SESSION = 'July–Dec. 2026';
const EFFECTIVE_FROM = '2026-07-27';

const DEPT = {
  IT: 'c4b46322-a354-4b62-9d04-3b7b51a0ff2d',
  CSE: 'd59a3fe2-803c-49f6-8ac8-0384ee8aed05',
  CSD: '252095d7-6b4b-4f61-9156-818384f89a14',
};

const teachersData = await db.read('teachers.json');
const usersData = await db.read('users.json');
const roomsData = await db.read('classrooms.json');
const subjectsData = await db.read('subjects.json');
const timetableData = await db.read('timetable.json');

// 1. Ensure missing CSE faculty exist in teachers.json & users.json
async function ensureTeacher({ fullName, email, departmentId, department, designation = 'Assistant Professor' }) {
  const existing = teachersData.find((t) =>
    t && ((t.email && t.email.toLowerCase() === email.toLowerCase()) || t.fullName.toLowerCase() === fullName.toLowerCase())
  );
  if (existing) return existing;

  const id = randomUUID();
  const teacher = {
    id,
    fullName,
    email,
    contactNumber: '',
    phone: '',
    departmentId,
    department,
    designation,
    subjectsTaught: [],
    assignedClassrooms: [],
    profileImage: null,
    active: true,
    createdAt: NOW_ISO,
  };
  teachersData.push(teacher);

  if (!usersData.some((u) => u && u.email && u.email.toLowerCase() === email.toLowerCase())) {
    const passwordHash = await bcrypt.hash('Teacher@123', 10);
    usersData.push({
      id: randomUUID(),
      email,
      passwordHash,
      role: 'teacher',
      teacherId: id,
      active: true,
      createdAt: NOW_ISO,
    });
  }
  return teacher;
}

const rkg = await ensureTeacher({
  fullName: 'Dr. R. K. Gupta',
  email: 'rk.gupta@mitsgwalior.in',
  departmentId: DEPT.CSE,
  department: 'Computer Science & Engineering',
  designation: 'Professor',
});
const ka = await ensureTeacher({
  fullName: 'Dr. Khushboo Agarwal',
  email: 'khushboo.agarwal@mitsgwalior.in',
  departmentId: DEPT.CSE,
  department: 'Computer Science & Engineering',
  designation: 'Assistant Professor',
});
const mp = await ensureTeacher({
  fullName: 'Dr. Mahesh Parmar',
  email: 'mahesh.parmar@mitsgwalior.in',
  departmentId: DEPT.CSE,
  department: 'Computer Science & Engineering',
  designation: 'Assistant Professor',
});

function findTeacherByEmailOrName(email, fallbackNamePat) {
  const byEmail = email ? teachersData.find((t) => t.email && t.email.toLowerCase() === email.toLowerCase()) : null;
  if (byEmail) return byEmail;
  if (fallbackNamePat) {
    return teachersData.find((t) => fallbackNamePat.test(t.fullName || ''));
  }
  return null;
}

// Faculty lookup tables
const IT_FACULTY = {
  AT: findTeacherByEmailOrName('atiwari@mitsgwalior.in'),
  SS: findTeacherByEmailOrName('dr.sanjiv@mitsgwalior.in'),
  PJ: findTeacherByEmailOrName('pkjohari@mitsgwalior.in'),
  AS: findTeacherByEmailOrName('abhilashsonkerit@mitsgwalior.in'),
  VS: findTeacherByEmailOrName('vikassejwar@mitsgwalior.in'),
  RKS: findTeacherByEmailOrName('rajeevkumar@mitsgwalior.in'),
  NB: findTeacherByEmailOrName('neha.bharadwaj@mitsgwalior.in'),
  VR: findTeacherByEmailOrName('vikramraj@mitsgwalior.in'),
  GS: findTeacherByEmailOrName('gulshan.soni@mitsgwalior.in'),
  AS1: findTeacherByEmailOrName('aaradhana.saxena@mitsgwalior.in'),
  SS1: findTeacherByEmailOrName('shubham.sharma@mitsgwalior.in'),
  KD: findTeacherByEmailOrName('kumud.dixit@mitsgwalior.in'),
  SG: findTeacherByEmailOrName('surbhi.gupta@mitsgwalior.in'),
  TS: findTeacherByEmailOrName('tanuja.sharma@mitsgwalior.in'),
};

const CSE_FACULTY = {
  RKG: rkg,
  MD: findTeacherByEmailOrName('manish.dixit@mitsgwalior.in'),
  KA: ka,
  JJ: findTeacherByEmailOrName('jaimala.jha@mitsgwalior.in'),
  MP: mp,
  AM: findTeacherByEmailOrName('amit.kumar.manjhvar@mitsgwalior.in'),
  RKS: findTeacherByEmailOrName('ranjeet.kumar.singh@mitsgwalior.in'),
  SP: findTeacherByEmailOrName('smita.parte@mitsgwalior.in'),
  DKL: findTeacherByEmailOrName('devesh.kumar.lal@mitsgwalior.in'),
  GDK: findTeacherByEmailOrName('gagandeep.kaur@mitsgwalior.in'),
  KNT: findTeacherByEmailOrName('kuldeep.narayan.tripathi@mitsgwalior.in'),
  RA: findTeacherByEmailOrName('rohit.agrawal@mitsgwalior.in'),
  RD: findTeacherByEmailOrName('rahul.dubey.csd@mitsgwalior.in'),
  PKJ: findTeacherByEmailOrName('praphula.kumar.jain@mitsgwalior.in'),
  NJ: findTeacherByEmailOrName('nishant.jain@mitsgwalior.in'),
  AT: findTeacherByEmailOrName('ashish.tomar@mitsgwalior.in'),
  KRB: findTeacherByEmailOrName('kirti.raj.bhatele@mitsgwalior.in'),
  SA: findTeacherByEmailOrName('saurabh.agarwal@mitsgwalior.in'),
  MR: findTeacherByEmailOrName('manojeet.roy@mitsgwalior.in'),
  PM: findTeacherByEmailOrName('pooja.mishra@mitsgwalior.in'),
  LA: findTeacherByEmailOrName('lalita.agrawal@mitsgwalior.in'),
  JM: findTeacherByEmailOrName('jigyasa.mishra@mitsgwalior.in'),
  AA: findTeacherByEmailOrName('arti.ahirwar@mitsgwalior.in'),
  MPS: findTeacherByEmailOrName('mona.pandey.sharma@mitsgwalior.in'),
  MSP: findTeacherByEmailOrName('manisha.pathak@mitsgwalior.in'),
  YR: findTeacherByEmailOrName('yamini.ricchariya@mitsgwalior.in'),
  SKB: findTeacherByEmailOrName('s.k.bhardwaj@mitsgwalior.in'),
  DKM: findTeacherByEmailOrName('mishradilip3826@mitsgwalior.in'),
  BT: findTeacherByEmailOrName('barkha.tiwari@mitsgwalior.in'),
  AC: findTeacherByEmailOrName('arzoo.choubey@mitsgwalior.in'),
  REEMA: findTeacherByEmailOrName('reema.sharma@mitsgwalior.in'),
  NIDHI: findTeacherByEmailOrName('nidhi.humnekar@mitsgwalior.in'),
};

function resolveTeachers(codes, map) {
  const matched = [];
  const rawCodes = [];
  for (const code of codes) {
    if (!code) continue;
    rawCodes.push(code);
    const t = map[code] || IT_FACULTY[code] || CSE_FACULTY[code];
    if (t && !matched.some((m) => m.id === t.id)) {
      matched.push({ code, teacher: t });
    }
  }
  if (matched.length === 0) {
    return {
      teacherId: '',
      teacherNames: rawCodes.includes('NRGF') ? 'NRGF (Guest Faculty)' : 'Department / Unassigned',
      facultyCodes: rawCodes,
    };
  }
  const names = [];
  for (const c of rawCodes) {
    const hit = map[c] || IT_FACULTY[c] || CSE_FACULTY[c];
    if (hit) names.push(hit.fullName);
    else if (c === 'NRGF') names.push('NRGF');
    else names.push(c);
  }
  const res = {
    teacherId: matched[0].teacher.id,
    teacherNames: [...new Set(names)].join(' + '),
    facultyCodes: rawCodes,
  };
  if (matched.length > 1) {
    res.coTeacherIds = matched.slice(1).map((m) => m.teacher.id);
  }
  return res;
}

// 2. Ensure all classrooms & lab rooms exist in classrooms.json
function ensureRoom({ name, roomNumber, building = 'Main Building', floor = '1', capacity = 30, roomType = 'Laboratory', facilities = ['PCs', 'Projector'] }) {
  const hit = roomsData.find((r) =>
    r && ((r.roomNumber && r.roomNumber.toLowerCase() === roomNumber.toLowerCase()) ||
      (r.name && r.name.toLowerCase() === name.toLowerCase()))
  );
  if (hit) return hit;
  const created = {
    id: randomUUID(),
    name,
    roomNumber,
    classroomNumber: roomNumber,
    building,
    floor: String(floor),
    floorNumber: Number(floor) || 0,
    capacity,
    seatingCapacity: capacity,
    roomType,
    availabilityStatus: 'available',
    facilities,
    resources: facilities,
    active: true,
    createdAt: NOW_ISO,
  };
  roomsData.push(created);
  return created;
}

const ROOM_IDS = {
  SH5: ensureRoom({ name: 'J023 – SH-5', roomNumber: 'J023', floor: '0', capacity: 70, roomType: 'Seminar Hall' }),
  SH7: ensureRoom({ name: 'SH-7 J102', roomNumber: 'J102', floor: '1', capacity: 70, roomType: 'Seminar Hall' }),
  SH8: ensureRoom({ name: 'SH-8 J103', roomNumber: 'J103', floor: '1', capacity: 70, roomType: 'Seminar Hall' }),
  SH11: ensureRoom({ name: 'SH-11 J106', roomNumber: 'J106', floor: '1', capacity: 70, roomType: 'Language Lab' }),
  R113A: ensureRoom({ name: 'Classroom 113A J115', roomNumber: 'J115', floor: '1', capacity: 60, roomType: 'Classroom' }),
  R113B: ensureRoom({ name: 'Classroom 113B J116', roomNumber: 'J116', floor: '1', capacity: 60, roomType: 'Classroom' }),
  R103A: ensureRoom({ name: 'Classroom 103A J121', roomNumber: 'J121', floor: '1', capacity: 60, roomType: 'Classroom' }),
  R105: ensureRoom({ name: 'Classroom 105 J108', roomNumber: 'J108', floor: '1', capacity: 60, roomType: 'Classroom' }),
  R119: ensureRoom({ name: 'Classroom 119 J119', roomNumber: 'J119', floor: '1', capacity: 60, roomType: 'Classroom' }),
  R004: ensureRoom({ name: 'Room 004', roomNumber: '004', floor: '0', capacity: 80, roomType: 'Classroom' }),
  LT2: ensureRoom({ name: 'LT-2 (Lecture Theatre 2)', roomNumber: 'LT-2', floor: '0', capacity: 120, roomType: 'Lecture Theatre' }),
  PL1: ensureRoom({ name: 'PL-1 (Programming Lab 1)', roomNumber: 'PL-1', floor: '0', capacity: 35 }),
  PL2: ensureRoom({ name: 'PL-2 (Programming Lab 2)', roomNumber: 'PL-2', floor: '0', capacity: 35 }),
  PL3: ensureRoom({ name: 'PL-3 / J143 (Data Science Lab)', roomNumber: 'PL-3', floor: '1', capacity: 35 }),
  PL4: ensureRoom({ name: 'PL-4 / J142 (ML Lab)', roomNumber: 'PL-4', floor: '1', capacity: 35 }),
  PL5: ensureRoom({ name: 'PL-5 (Programming Lab 5)', roomNumber: 'PL-5', floor: '0', capacity: 35 }),
  CCLAB: ensureRoom({ name: 'CC Lab / J140 (Cloud Computing Lab)', roomNumber: 'CC Lab', floor: '1', capacity: 35 }),
  DCSLAB: ensureRoom({ name: 'DCS Lab / J133 (Digital Circuit Lab)', roomNumber: 'DCS Lab', floor: '1', capacity: 35 }),
  IT_DSLAB: ensureRoom({ name: 'IT DS Lab (J146)', roomNumber: 'DS Lab', floor: '1', capacity: 35 }),
  IT_CLLAB: ensureRoom({ name: 'IT CL Lab (J141)', roomNumber: 'CL Lab', floor: '1', capacity: 35 }),
  IT_PLLAB: ensureRoom({ name: 'IT PL Lab (J144)', roomNumber: 'PL Lab', floor: '1', capacity: 35 }),
};

function roomMeta(roomKey, labelOverride = '') {
  if (!roomKey) {
    return { building: 'Campus', floor: '', classroomNumber: labelOverride || 'Institutional Slot', classroomId: '' };
  }
  const r = ROOM_IDS[roomKey];
  return {
    building: r.building || 'Main Building',
    floor: String(r.floor ?? ''),
    classroomNumber: labelOverride || r.roomNumber || r.name,
    classroomId: r.id,
  };
}

// 3. Ensure all subjects exist
function ensureSubject({ code, name, branch, departmentId }) {
  const existing = subjectsData.find((s) =>
    s && String(s.code || '').toLowerCase() === String(code).toLowerCase() && s.branch === branch
  );
  if (existing) return existing;
  const sub = {
    id: randomUUID(),
    name,
    code,
    branch,
    departmentId,
    active: true,
    createdAt: NOW_ISO,
  };
  subjectsData.push(sub);
  return sub;
}

const IT_SUBJECT_DEFS = [
  ['16261101', 'Introduction to Information Technology'],
  ['16261102', 'Computer Programming'],
  ['16261103', 'Digital Logic Design'],
  ['16261104', 'Discrete Structures'],
  ['16261105', 'Statistical Techniques'],
  ['16261106', 'Computer Programming Lab'],
  ['16261107', 'IT Workshop'],
  ['16261108', 'Semester Proficiency'],
  ['16261109', 'Micro Project-I'],
  ['16261110', 'Language Lab'],
  ['16261111', 'Mandatory Induction Programme (MIP)'],
  ['IT-NEC', 'Novel Engaging Course (NEC)'],
  ['IT-MENTOR', 'Mentor Mentee Meeting'],
];
const IT_SUBJ = Object.fromEntries(IT_SUBJECT_DEFS.map(([code, name]) => [
  code,
  ensureSubject({ code, name, branch: 'IT', departmentId: DEPT.IT }),
]));

const CSE_SUBJECT_DEFS = [
  // 1st Sem
  ['15261101', 'Emerging Technologies in Computer Science'],
  ['15261102', 'Computer Programming'],
  ['15261103', 'Digital Electronics'],
  ['15261104', 'Cyber World and Security Concern'],
  ['15261105', 'Engineering Mathematics-I'],
  ['15261106', 'Computer Programming Lab'],
  ['15261107', 'CS Foundation Lab (Digital Electronics Lab)'],
  ['15261108', 'Semester Proficiency'],
  ['15261109', 'Micro Project-I'],
  ['15261110', 'Language Lab'],
  ['15261111', 'Mandatory Workshop on Report Writing'],
  ['15261112', 'Induction Programme'],
  // 3rd Sem
  ['15252101', 'Engineering Mathematics-II'],
  ['15252102', 'Data Structures'],
  ['15252103', 'Database Management System'],
  ['15252104', 'Software Engineering'],
  ['15252105', 'Computer Networks'],
  ['15252106', 'Data Structures Lab'],
  ['15252107', 'Database Management System Lab'],
  ['15252108', 'Problem Solving through Python Programming'],
  ['15252109', 'Semester Proficiency'],
  ['15252110', 'Macro Project-I'],
  ['15252111', 'Self-learning / Presentation (SWAYAM/NPTEL/MOOC)'],
  ['15252112', 'Cyber Security'],
  ['NECXXXXX', 'Novel Engaging Course (Activity Based Learning)'],
  // 5th Sem
  ['15243101', 'Compiler Design'],
  ['15243102', 'Optimization Techniques'],
  ['15243103', 'Artificial Intelligence & Machine Learning'],
  ['15243104', 'Blockchain Technology & Cryptography'],
  ['15243105', 'Departmental Elective-I (DE-1)'],
  ['15243106', 'Blockchain Technology & Cryptography Lab'],
  ['15243107', 'Artificial Intelligence & Machine Learning Lab'],
  ['15243108', 'Java Programming Lab'],
  ['15243109', 'Semester Proficiency'],
  ['15243110', 'Cornerstone Project'],
  ['15243111', 'Supply Chain Management'],
  ['15243112', 'Mandatory Workshop (IoT / Dept Level)'],
  // 7th Sem
  ['1000008', 'Universal Human Values & Professional Ethics (UHVPE)'],
  ['OC-2', 'Open Category-2 (OC-2)'],
  ['DE-2', 'Departmental Elective-II Mentoring'],
  ['DE-3', 'Departmental Elective-III Mentoring'],
  ['3150701', 'Departmental Lab'],
  ['3150702', 'Creative Problem Solving'],
  ['3150703', 'Professional Skills & Competencies (PSC)'],
];
const CSE_SUBJ = Object.fromEntries(CSE_SUBJECT_DEFS.map(([code, name]) => [
  code,
  ensureSubject({ code, name, branch: 'CSE', departmentId: DEPT.CSE }),
]));

// Also register CSD subjects from Page 2-3 Course Details
const CSD_SUBJECT_DEFS = [
  ['29251101', 'Virtual Design & Graphics (ICSD)'],
  ['29251102', 'Computer Programming'],
  ['29251103', 'Digital Circuit Design'],
  ['29251104', 'Cyber World and Security Concern'],
  ['29251105', 'Linear Algebra'],
  ['29251106', 'Computer Programming Lab'],
  ['29251107', 'Virtual Design & Graphics Lab'],
  ['29251108', 'Semester Proficiency'],
  ['29251109', 'Micro Project-I'],
  ['29251110', 'Language Lab'],
  ['29252101', 'Probability and Random Process'],
  ['29252102', 'Data Structures'],
  ['29252103', 'Software Engineering'],
  ['29252104', 'Web Technologies'],
  ['29252105', 'Database Management System'],
  ['29252106', 'Data Structures Lab'],
  ['29252107', 'Database Management System Lab'],
  ['29252108', 'Problem Solving through Python Programming'],
  ['29252109', 'Semester Proficiency'],
  ['29252110', 'Macro Project-I'],
  ['29252112', 'Self-learning / Presentation (SWAYAM/NPTEL/MOOC)'],
  ['29252113', 'Cyber Security'],
  ['29243101', 'Compiler Design'],
  ['29243102', 'IoT System Design'],
  ['29243103', 'Artificial Intelligence & Machine Learning'],
  ['29243104', 'Microprocessor & Interfacing'],
  ['29243105', 'Departmental Elective-I'],
  ['29243106', 'IoT System Design Lab'],
  ['29243107', 'Artificial Intelligence & Machine Learning Lab'],
  ['29243108', 'Java Programming Lab'],
  ['29243109', 'Semester Proficiency'],
  ['29243110', 'Cornerstone Project'],
  ['29243111', 'Supply Chain Management'],
  ['3290701', 'Departmental Lab'],
  ['3290702', 'Creative Problem Solving'],
  ['3290703', 'Professional Skills & Competencies (PSC)'],
];
const CSD_SUBJ = Object.fromEntries(CSD_SUBJECT_DEFS.map(([code, name]) => [
  code,
  ensureSubject({ code, name, branch: 'CSD', departmentId: DEPT.CSD }),
]));

// Remove any prior IT/CSE/CSD entries for idempotency while preserving all AI/AIR/AI&DS/AIML entries
const preservedEntries = timetableData.filter((e) => !['IT', 'CSE', 'CSD', 'CSE & CSD'].includes(e?.branch));
const newEntries = [];

function pushEntry({
  deptId,
  branch,
  branches,
  semester,
  section,
  day,
  startTime,
  endTime,
  subject,
  subjectNameOverride = '',
  facultyCodes = [],
  facultyMap,
  roomKey,
  roomLabel = '',
}) {
  const teacherInfo = resolveTeachers(facultyCodes, facultyMap);
  const rm = roomMeta(roomKey, roomLabel);
  newEntries.push({
    id: randomUUID(),
    teacherId: teacherInfo.teacherId,
    ...(teacherInfo.coTeacherIds ? { coTeacherIds: teacherInfo.coTeacherIds } : {}),
    teacherNames: teacherInfo.teacherNames,
    facultyCodes: teacherInfo.facultyCodes,
    subjectId: subject.id,
    subjectName: subjectNameOverride || subject.name,
    subjectCode: subject.code,
    departmentId: deptId,
    branch,
    branches: branches || [branch],
    semester,
    classOrSemester: `${branch} · ${semester}`,
    section,
    day,
    startTime,
    endTime,
    building: rm.building,
    floor: rm.floor,
    classroomNumber: rm.classroomNumber,
    classroomId: rm.classroomId,
    session: SESSION,
    effectiveFrom: EFFECTIVE_FROM,
    active: true,
    createdAt: NOW_ISO,
  });
}

// =========================================================================
// PDF 1: IT Semester-I (Sections A & B) — Room SH-5 (J023)
// =========================================================================
function addIt1(section, day, startTime, endTime, code, facultyCodes, roomKey = 'SH5', roomLabel = '') {
  pushEntry({
    deptId: DEPT.IT,
    branch: 'IT',
    branches: ['IT'],
    semester: 'I Sem',
    section,
    day,
    startTime,
    endTime,
    subject: IT_SUBJ[code],
    facultyCodes,
    facultyMap: IT_FACULTY,
    roomKey,
    roomLabel,
  });
}

// IT Section A
addIt1('Section A', 'Monday', '10:00', '11:00', '16261101', ['VS']);
addIt1('Section A', 'Monday', '11:00', '12:00', '16261103', ['RKS']);
addIt1('Section A', 'Monday', '12:00', '13:00', '16261102', ['AS1']);
addIt1('Section A', 'Monday', '14:00', '16:00', '16261106', ['AS1', 'SG'], 'IT_DSLAB', 'DS Lab');
addIt1('Section A', 'Monday', '14:00', '16:00', '16261109', ['GS', 'VS'], 'IT_CLLAB', 'CL Lab');
addIt1('Section A', 'Monday', '16:00', '17:00', 'IT-MENTOR', []);

addIt1('Section A', 'Tuesday', '14:00', '15:00', '16261104', ['VR']);
addIt1('Section A', 'Tuesday', '15:00', '16:00', '16261105', []);
addIt1('Section A', 'Tuesday', '16:00', '18:00', '16261111', ['GS']);

addIt1('Section A', 'Wednesday', '10:00', '11:00', '16261101', ['VS']);
addIt1('Section A', 'Wednesday', '11:00', '13:00', '16261107', ['VS', 'TS'], 'IT_DSLAB', 'DS Lab');
addIt1('Section A', 'Wednesday', '11:00', '13:00', '16261109', ['GS', 'RKS'], 'IT_PLLAB', 'PL Lab');
addIt1('Section A', 'Wednesday', '14:00', '15:00', '16261103', ['RKS']);
addIt1('Section A', 'Wednesday', '15:00', '16:00', '16261104', ['VR']);
addIt1('Section A', 'Wednesday', '16:00', '18:00', '16261106', ['AS1', 'SG'], 'IT_DSLAB', 'DS Lab');
addIt1('Section A', 'Wednesday', '16:00', '18:00', '16261107', ['VS', 'TS'], 'IT_CLLAB', 'CL Lab');

addIt1('Section A', 'Thursday', '10:00', '11:00', '16261101', ['VS']);
addIt1('Section A', 'Thursday', '11:00', '13:00', '16261110', [], 'SH11', 'J106 (SH-11)');
addIt1('Section A', 'Thursday', '14:00', '15:00', '16261104', ['VR']);
addIt1('Section A', 'Thursday', '15:00', '16:00', '16261105', []);
addIt1('Section A', 'Thursday', '16:00', '17:00', '16261102', ['AS1']);
addIt1('Section A', 'Thursday', '17:00', '18:00', 'IT-NEC', []);

addIt1('Section A', 'Friday', '11:00', '12:00', '16261103', ['RKS', 'NRGF']);
addIt1('Section A', 'Friday', '12:00', '13:00', '16261105', ['NRGF']);
addIt1('Section A', 'Friday', '14:00', '16:00', '16261108', ['TS', 'RKS']);

// Note: clarify batch sections for split labs in Section A
newEntries.forEach((e) => {
  if (e.branch === 'IT' && e.section === 'Section A' && e.day === 'Monday' && e.subjectCode === '16261106') e.section = 'Section A · Batch-A1';
  if (e.branch === 'IT' && e.section === 'Section A' && e.day === 'Monday' && e.subjectCode === '16261109') e.section = 'Section A · Batch-A2';
  if (e.branch === 'IT' && e.section === 'Section A' && e.day === 'Wednesday' && e.subjectCode === '16261107' && e.startTime === '11:00') e.section = 'Section A · Batch-A2';
  if (e.branch === 'IT' && e.section === 'Section A' && e.day === 'Wednesday' && e.subjectCode === '16261109') e.section = 'Section A · Batch-A1';
  if (e.branch === 'IT' && e.section === 'Section A' && e.day === 'Wednesday' && e.subjectCode === '16261106') e.section = 'Section A · Batch-A2';
  if (e.branch === 'IT' && e.section === 'Section A' && e.day === 'Wednesday' && e.subjectCode === '16261107' && e.startTime === '16:00') e.section = 'Section A · Batch-A1';
  if (e.branch === 'IT' && e.section === 'Section A' && e.day === 'Thursday' && e.subjectCode === '16261110') e.section = 'Section A · Batch-A1+A2';
});

// IT Section B
addIt1('Section B · Batch-B1', 'Monday', '11:00', '13:00', '16261109', ['AS', 'NB'], 'IT_DSLAB', 'DS Lab');
addIt1('Section B · Batch-B2', 'Monday', '11:00', '13:00', '16261107', ['VS', 'KD'], 'IT_PLLAB', 'PL Lab');
addIt1('Section B', 'Monday', '14:00', '15:00', '16261103', ['RKS']);
addIt1('Section B', 'Monday', '15:00', '16:00', '16261105', []);
addIt1('Section B', 'Monday', '16:00', '17:00', '16261104', ['VR']);
addIt1('Section B', 'Monday', '17:00', '18:00', 'IT-MENTOR', []);

addIt1('Section B', 'Tuesday', '10:00', '11:00', '16261101', ['VS']);
addIt1('Section B', 'Tuesday', '11:00', '12:00', '16261102', ['AS1']);
addIt1('Section B', 'Tuesday', '12:00', '13:00', '16261103', ['RKS']);
addIt1('Section B · Batch-B1', 'Tuesday', '14:00', '16:00', '16261107', ['VS', 'NB'], 'IT_CLLAB', 'CL Lab');
addIt1('Section B · Batch-B2', 'Tuesday', '14:00', '16:00', '16261106', ['AS1', 'SG'], 'IT_DSLAB', 'DS Lab');

addIt1('Section B', 'Wednesday', '11:00', '12:00', '16261105', []);
addIt1('Section B', 'Wednesday', '12:00', '13:00', '16261102', ['AS1']);
addIt1('Section B', 'Wednesday', '14:00', '16:00', '16261108', ['TS', 'AS', 'NRGF']);

addIt1('Section B', 'Thursday', '11:00', '12:00', '16261104', ['VR'], 'SH5', 'J023 (SH-5)');
addIt1('Section B', 'Thursday', '12:00', '13:00', '16261101', ['VS']);
addIt1('Section B', 'Thursday', '14:00', '15:00', '16261103', ['RKS', 'NRGF']);
addIt1('Section B', 'Thursday', '15:00', '17:00', '16261111', ['AS', 'NRGF']);
addIt1('Section B', 'Thursday', '17:00', '18:00', 'IT-NEC', []);

addIt1('Section B', 'Friday', '10:00', '11:00', '16261105', []);
addIt1('Section B', 'Friday', '11:00', '12:00', '16261104', ['VR']);
addIt1('Section B', 'Friday', '12:00', '13:00', '16261101', ['VS']);
addIt1('Section B · Batch-B1+B2', 'Friday', '14:00', '16:00', '16261110', [], 'SH11', 'J106 (SH-11)');
addIt1('Section B · Batch-B2', 'Friday', '16:00', '18:00', '16261109', ['TJ', 'GS'], 'IT_PLLAB', 'PL Lab');
addIt1('Section B · Batch-B1', 'Friday', '16:00', '18:00', '16261106', ['AS1', 'SS1'], 'IT_DSLAB', 'DS Lab');

// =========================================================================
// PDF 2: CSE + CSD Master Time Table (1st, 3rd, 5th, 7th Sem)
// =========================================================================
function addCse(semester, section, day, startTime, endTime, code, facultyCodes, roomKey, roomLabel = '', extra = {}) {
  pushEntry({
    deptId: extra.deptId || DEPT.CSE,
    branch: extra.branch || 'CSE',
    branches: extra.branches || ['CSE'],
    semester,
    section,
    day,
    startTime,
    endTime,
    subject: extra.subject || CSE_SUBJ[code],
    subjectNameOverride: extra.subjectNameOverride || '',
    facultyCodes,
    facultyMap: CSE_FACULTY,
    roomKey,
    roomLabel,
  });
}

// --- I Sem CSE ---
// Monday
addCse('I Sem', 'Sec A', 'Monday', '10:00', '11:00', '15261102', ['LA'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A', 'Monday', '11:00', '13:00', '15261110', ['AC'], 'SH11', 'J106 (SH-11)');
addCse('I Sem', 'Sec A', 'Monday', '16:00', '17:00', '15261101', ['NJ'], 'R119', 'J119');
addCse('I Sem', 'Sec B', 'Monday', '11:00', '12:00', '15261104', ['KRB'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Monday', '12:00', '13:00', '15261105', ['DKM'], 'R113B', 'J116 (113B)');
// Shared I Sem Mon 14:00-16:00 Labs
addCse('I Sem', 'Sec A & B · B1', 'Monday', '14:00', '16:00', '15261106', ['YR', 'LA'], 'PL1', 'PL-1');
addCse('I Sem', 'Sec A & B · B2', 'Monday', '14:00', '16:00', '15261107', ['RKG', 'MSP'], 'DCSLAB', 'DCS Lab');
addCse('I Sem', 'Sec A & B · B3', 'Monday', '14:00', '16:00', '15261109', ['MPS', 'PM'], 'PL2', 'PL-2');

// Tuesday
addCse('I Sem', 'Sec A', 'Tuesday', '10:00', '11:00', '15261104', ['KRB'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A', 'Tuesday', '11:00', '12:00', '15261103', ['RKG'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A', 'Tuesday', '12:00', '13:00', '15261105', ['SKB'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A · B1+B2', 'Tuesday', '14:00', '16:00', '15261108', ['JJ', 'AA'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec B · B3+B4', 'Tuesday', '10:00', '12:00', '15261108', ['MP', 'RA'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Tuesday', '12:00', '13:00', '15261101', ['NJ'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Tuesday', '14:00', '16:00', '15261110', ['AC'], 'SH11', 'J106 (SH-11)');
addCse('I Sem', 'Sec B', 'Tuesday', '16:00', '17:00', '15261102', ['YR'], 'R113B', 'J116 (113B)');

// Wednesday
addCse('I Sem', 'Sec A & B · B2', 'Wednesday', '11:00', '13:00', '15261106', ['YR', 'LA'], 'PL1', 'PL-1');
addCse('I Sem', 'Sec A & B · B3', 'Wednesday', '11:00', '13:00', '15261107', ['RKG', 'MSP'], 'DCSLAB', 'DCS Lab');
addCse('I Sem', 'Sec A & B · B1', 'Wednesday', '11:00', '13:00', '15261109', ['MPS', 'PM'], 'PL2', 'PL-2');
addCse('I Sem', 'Sec A', 'Wednesday', '14:00', '15:00', '15261103', ['RKG'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A', 'Wednesday', '15:00', '16:00', '15261105', ['SKB'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A', 'Wednesday', '16:00', '17:00', '15261101', ['NJ'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec B', 'Wednesday', '14:00', '15:00', '15261105', ['DKM'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Wednesday', '15:00', '16:00', '15261103', ['RKG'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Wednesday', '16:00', '17:00', '15261102', ['YR'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Wednesday', '17:00', '18:00', '15261101', ['NJ'], 'R113B', 'J116 (113B)');

// Thursday
addCse('I Sem', 'Sec A & B · B3', 'Thursday', '11:00', '13:00', '15261106', ['YR', 'LA'], 'PL1', 'PL-1');
addCse('I Sem', 'Sec A & B · B1', 'Thursday', '11:00', '13:00', '15261107', ['RKG', 'MSP'], 'DCSLAB', 'DCS Lab');
addCse('I Sem', 'Sec A & B · B2', 'Thursday', '11:00', '13:00', '15261109', ['MPS', 'PM'], 'PL2', 'PL-2');
addCse('I Sem', 'Sec A', 'Thursday', '14:00', '15:00', '15261103', ['RKG'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec B', 'Thursday', '14:00', '15:00', '15261105', ['DKM'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Thursday', '15:00', '16:00', '15261103', ['RKG'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Thursday', '16:00', '17:00', '15261104', ['KRB'], 'R113B', 'J116 (113B)');

// Friday
addCse('I Sem', 'Sec A', 'Friday', '10:00', '11:00', '15261104', ['KRB'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A', 'Friday', '11:00', '12:00', '15261102', ['LA'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A', 'Friday', '12:00', '13:00', '15261105', ['SKB'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec A', 'Friday', '14:00', '15:00', '15261101', ['NJ'], 'R113A', 'J115 (113A)');
addCse('I Sem', 'Sec B', 'Friday', '12:00', '13:00', '15261104', ['KRB'], 'R113B', 'J116 (113B)');
addCse('I Sem', 'Sec B', 'Friday', '14:00', '15:00', '15261103', ['RKG'], 'SH8', 'J103 (SH-8)');
addCse('I Sem', 'Sec B', 'Friday', '15:00', '16:00', '15261101', ['NJ'], 'SH8', 'J103 (SH-8)');

// --- III Sem CSE ---
// Monday
addCse('III Sem', 'Sec A', 'Monday', '11:00', '12:00', '15252101', ['SKB'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Monday', '12:00', '13:00', '15252102', ['JM'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Monday', '16:00', '17:00', '15252109', ['JM', 'JJ'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Monday', '17:00', '18:00', '15252109', ['JM', 'SP'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec B', 'Monday', '10:00', '11:00', '15252103', ['RD'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Monday', '11:00', '12:00', '15252102', ['JM'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Monday', '12:00', '13:00', '15252101', ['SKB'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec A & B · B1', 'Monday', '14:00', '16:00', '15252106', ['JM', 'MR'], 'PL3', 'PL-3');
addCse('III Sem', 'Sec A & B · B2', 'Monday', '14:00', '16:00', '15252107', ['RD', 'GDK'], 'PL4', 'PL-4');
addCse('III Sem', 'Sec A & B · B3', 'Monday', '14:00', '16:00', '15252108', ['DKL', 'KRB'], 'CCLAB', 'CC Lab');
addCse('III Sem', 'Sec A & B · B4', 'Monday', '14:00', '16:00', '15252110', ['AT', 'SP'], 'PL5', 'PL-5');

// Tuesday
addCse('III Sem', 'Sec A', 'Tuesday', '10:00', '11:00', '15252105', ['KNT'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Tuesday', '11:00', '12:00', '15252101', ['SKB'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Tuesday', '12:00', '13:00', '15252102', ['JM'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Tuesday', '14:00', '15:00', '15252112', ['KA'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Tuesday', '15:00', '16:00', '15252103', ['RD'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Tuesday', '16:00', '17:00', '15252111', ['KA', 'AM'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec B', 'Tuesday', '11:00', '12:00', '15252104', ['MPS'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Tuesday', '12:00', '13:00', '15252103', ['RD'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Tuesday', '14:00', '15:00', '15252101', ['SKB'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Tuesday', '15:00', '16:00', '15252105', ['KNT'], 'SH7', 'J102 (SH-7)');

// Wednesday
addCse('III Sem', 'Sec A', 'Wednesday', '10:00', '11:00', '15252104', ['MPS'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Wednesday', '14:00', '15:00', '15252112', ['KA'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Wednesday', '15:00', '16:00', '15252103', ['RD'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec B', 'Wednesday', '10:00', '11:00', '15252102', ['JM'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Wednesday', '14:00', '15:00', '15252104', ['MPS'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Wednesday', '15:00', '16:00', '15252112', ['KA'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Wednesday', '16:00', '18:00', '15252109', ['RKS', 'AM'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec A & B · B2', 'Wednesday', '11:00', '13:00', '15252106', ['JM', 'MR'], 'PL3', 'PL-3');
addCse('III Sem', 'Sec A & B · B3', 'Wednesday', '11:00', '13:00', '15252107', ['RD', 'GDK'], 'PL4', 'PL-4');
addCse('III Sem', 'Sec A & B · B4', 'Wednesday', '11:00', '13:00', '15252108', ['DKL', 'KRB'], 'CCLAB', 'CC Lab');
addCse('III Sem', 'Sec A & B · B1', 'Wednesday', '11:00', '13:00', '15252110', ['AT', 'SP'], 'PL5', 'PL-5');

// Thursday
addCse('III Sem', 'Sec A', 'Thursday', '10:00', '11:00', '15252102', ['JM'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Thursday', '14:00', '15:00', '15252103', ['RD'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Thursday', '15:00', '16:00', '15252104', ['MPS'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Thursday', '16:00', '17:00', '15252105', ['KNT'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec B', 'Thursday', '10:00', '11:00', '15252104', ['MPS'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Thursday', '14:00', '16:00', '15252111', ['KRB', 'SA'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Thursday', '16:00', '17:00', '15252112', ['KA'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Thursday', '17:00', '18:00', '15252105', ['KNT'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec A & B · B3', 'Thursday', '11:00', '13:00', '15252106', ['JM', 'MP'], 'PL3', 'PL-3');
addCse('III Sem', 'Sec A & B · B4', 'Thursday', '11:00', '13:00', '15252107', ['RD', 'GDK'], 'PL4', 'PL-4');
addCse('III Sem', 'Sec A & B · B1', 'Thursday', '11:00', '13:00', '15252108', ['DKL', 'KRB'], 'CCLAB', 'CC Lab');
addCse('III Sem', 'Sec A & B · B2', 'Thursday', '11:00', '13:00', '15252110', ['AT', 'RA'], 'PL5', 'PL-5');

// Friday
addCse('III Sem', 'Sec A', 'Friday', '11:00', '12:00', '15252101', ['SKB'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Friday', '12:00', '13:00', '15252104', ['MPS'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec A', 'Friday', '16:00', '17:00', '15252105', ['KNT'], 'SH8', 'J103 (SH-8)');
addCse('III Sem', 'Sec B', 'Friday', '10:00', '11:00', '15252102', ['JM'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Friday', '11:00', '12:00', '15252103', ['RD'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Friday', '12:00', '13:00', '15252105', ['KNT'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec B', 'Friday', '16:00', '17:00', '15252101', ['SKB'], 'SH7', 'J102 (SH-7)');
addCse('III Sem', 'Sec A & B · B4', 'Friday', '14:00', '16:00', '15252106', ['JM', 'MR'], 'PL3', 'PL-3');
addCse('III Sem', 'Sec A & B · B1', 'Friday', '14:00', '16:00', '15252107', ['RD', 'GDK'], 'PL4', 'PL-4');
addCse('III Sem', 'Sec A & B · B2', 'Friday', '14:00', '16:00', '15252108', ['DKL', 'KRB'], 'CCLAB', 'CC Lab');
addCse('III Sem', 'Sec A & B · B3', 'Friday', '14:00', '16:00', '15252110', ['AT', 'SP'], 'PL5', 'PL-5');
addCse('III Sem', 'Sec A & B (NEC)', 'Friday', '17:00', '18:00', 'NECXXXXX', ['AM', 'KNT', 'DKL'], 'LT2', '113A / 113B / 105 / LT-2');

// --- V Sem CSE ---
// Monday
addCse('V Sem', 'Sec A', 'Monday', '10:00', '11:00', '15243104', ['AT'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Monday', '14:00', '15:00', '15243101', ['MP'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Monday', '15:00', '17:00', '15243105', [], 'R103A', 'J121 (103A)', { subjectNameOverride: 'DE-1 (NPTEL Concern Mentors)' });
addCse('V Sem', 'Sec B', 'Monday', '10:00', '11:00', '15243102', ['RA'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Monday', '14:00', '15:00', '15243111', ['AA'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Monday', '15:00', '16:00', '15243101', ['MP'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Monday', '16:00', '17:00', '15243104', ['AT'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec A & B · B1', 'Monday', '11:00', '13:00', '15243106', ['AT', 'RA'], 'PL3', 'PL-3');
addCse('V Sem', 'Sec A & B · B2', 'Monday', '11:00', '13:00', '15243107', ['SP', 'MR'], 'PL4', 'PL-4');
addCse('V Sem', 'Sec A & B · B3', 'Monday', '11:00', '13:00', '15243108', ['MPS', 'SA'], 'CCLAB', 'CC Lab');
addCse('V Sem', 'Sec A & B · B4', 'Monday', '11:00', '13:00', '15243110', ['NJ', 'RD'], 'PL2', 'PL-2');

// Tuesday
addCse('V Sem', 'Sec A', 'Tuesday', '12:00', '13:00', '15243111', ['KRB'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Tuesday', '14:00', '15:00', '15243102', ['RA'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Tuesday', '15:00', '16:00', '15243103', ['SP'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec B', 'Tuesday', '11:00', '12:00', '15243111', ['AA'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec B', 'Tuesday', '12:00', '13:00', '15243104', ['AT'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Tuesday', '14:00', '15:00', '15243103', ['SP'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Tuesday', '15:00', '16:00', '15243102', ['RA'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec A & B · B2', 'Tuesday', '16:00', '18:00', '15243106', ['AT', 'RA'], 'PL3', 'PL-3');
addCse('V Sem', 'Sec A & B · B3', 'Tuesday', '16:00', '18:00', '15243107', ['SP', 'MR'], 'PL4', 'PL-4');
addCse('V Sem', 'Sec A & B · B4', 'Tuesday', '16:00', '18:00', '15243108', ['MPS', 'SA'], 'CCLAB', 'CC Lab');
addCse('V Sem', 'Sec A & B · B1', 'Tuesday', '16:00', '18:00', '15243110', ['NJ', 'RD'], 'PL2', 'PL-2');

// Wednesday
addCse('V Sem', 'Sec A', 'Wednesday', '10:00', '12:00', '15243109', ['AA', 'JJ'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Wednesday', '12:00', '13:00', '15243101', ['MP'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Wednesday', '14:00', '15:00', '15243102', ['RA'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Wednesday', '15:00', '16:00', '15243103', ['SP'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec B', 'Wednesday', '11:00', '13:00', '15243109', ['YR', 'AA'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Wednesday', '14:00', '15:00', '15243103', ['SP'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Wednesday', '15:00', '16:00', '15243101', ['MP'], 'R105', 'J108 (105)');

// Thursday
addCse('V Sem', 'Sec A', 'Thursday', '14:00', '15:00', '15243103', ['SP'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Thursday', '15:00', '16:00', '15243104', ['AT'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec B', 'Thursday', '14:00', '15:00', '15243104', ['AT'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Thursday', '15:00', '16:00', '15243103', ['SP'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec A & B · B3', 'Thursday', '16:00', '18:00', '15243106', ['AT', 'RA'], 'PL3', 'PL-3');
addCse('V Sem', 'Sec A & B · B4', 'Thursday', '16:00', '18:00', '15243107', ['SP', 'MR'], 'PL4', 'PL-4');
addCse('V Sem', 'Sec A & B · B1', 'Thursday', '16:00', '18:00', '15243108', ['MPS', 'SA'], 'CCLAB', 'CC Lab');
addCse('V Sem', 'Sec A & B · B2', 'Thursday', '16:00', '18:00', '15243110', ['NJ', 'RD'], 'PL2', 'PL-2');

// Friday
addCse('V Sem', 'Sec A', 'Friday', '11:00', '12:00', '15243111', ['KRB'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Friday', '12:00', '13:00', '15243104', ['AT'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Friday', '14:00', '15:00', '15243101', ['MP'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec A', 'Friday', '15:00', '16:00', '15243102', ['RA'], 'R103A', 'J121 (103A)');
addCse('V Sem', 'Sec B', 'Friday', '14:00', '15:00', '15243102', ['RA'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec B', 'Friday', '15:00', '16:00', '15243101', ['MP'], 'R105', 'J108 (105)');
addCse('V Sem', 'Sec A & B · B4', 'Friday', '16:00', '18:00', '15243106', ['AT', 'RA'], 'PL3', 'PL-3');
addCse('V Sem', 'Sec A & B · B3', 'Friday', '16:00', '18:00', '15243107', ['SP', 'MR'], 'PL4', 'PL-4');
addCse('V Sem', 'Sec A & B · B2', 'Friday', '16:00', '18:00', '15243108', ['MPS', 'SA'], 'CCLAB', 'CC Lab');
addCse('V Sem', 'Sec A & B · B1', 'Friday', '16:00', '18:00', '15243110', ['NJ', 'RD'], 'PL2', 'PL-2');

// --- VII Sem CSE (+ shared CSD sessions) ---
// Monday
addCse('VII Sem', 'Sec A & B', 'Monday', '10:00', '11:00', 'DE-2', [], null, 'Institutional Slot');
addCse('VII Sem', 'Sec A', 'Monday', '11:00', '12:00', '1000008', ['YR'], 'R103A', 'J121 (103A)');
addCse('VII Sem', 'Sec B', 'Monday', '11:00', '12:00', '1000008', ['PKJ'], 'R105', 'J108 (105)');
addCse('VII Sem', 'Sec A & B', 'Monday', '12:00', '13:00', 'OC-2', ['RKS', 'SP', 'GDK', 'RD'], 'PL1', 'PL1/PL2/PL5/CCLAB');
addCse('VII Sem', 'CSE & CSD', 'Monday', '14:00', '17:00', '3150703', ['RA', 'KNT', 'SA', 'RKS'], 'R113A', 'J115 (113A)', {
  branch: 'CSE & CSD',
  branches: ['CSE', 'CSD'],
  subjectNameOverride: 'Basic & Competitive Coding Skills Module (PSC)',
});
addCse('VII Sem', 'Sec A & B', 'Monday', '17:00', '18:00', 'DE-2', [], null, 'Institutional Slot');

// Tuesday
addCse('VII Sem', 'Sec A', 'Tuesday', '10:00', '11:00', 'DE-3', [], null, 'Institutional Slot');
addCse('VII Sem', 'Sec A', 'Tuesday', '11:00', '12:00', '1000008', ['YR'], 'R105', 'J108 (105)');
addCse('VII Sem', 'Sec B', 'Tuesday', '11:00', '12:00', 'DE-3', [], null, 'Institutional Slot');
addCse('VII Sem', 'Sec A & B', 'Tuesday', '12:00', '13:00', 'OC-2', ['RKS', 'SP', 'GDK', 'RD'], 'PL1', 'PL1/PL2/PL5/CCLAB');
addCse('VII Sem', 'Sec A', 'Tuesday', '14:00', '15:00', 'DE-3', [], null, 'Institutional Slot');
addCse('VII Sem', 'Sec B', 'Tuesday', '14:00', '15:00', 'DE-2', [], null, 'Institutional Slot');

// Wednesday
addCse('VII Sem', 'Sec A & B', 'Wednesday', '10:00', '11:00', 'DE-2', [], null, 'Institutional Slot');
addCse('VII Sem', 'Sec A & B', 'Wednesday', '11:00', '12:00', 'DE-3', [], null, 'Institutional Slot');
addCse('VII Sem', 'Sec A & B', 'Wednesday', '12:00', '13:00', 'OC-2', ['RKS', 'SP', 'GDK', 'RD'], 'PL1', 'PL1/PL2/PL5/CCLAB');
addCse('VII Sem', 'CSE & CSD', 'Wednesday', '14:00', '15:30', '3150703', ['REEMA'], 'R004', '004', {
  branch: 'CSE & CSD',
  branches: ['CSE', 'CSD'],
  subjectNameOverride: 'Communication Skills Module (PSC)',
});
addCse('VII Sem', 'CSE & CSD', 'Wednesday', '15:30', '17:00', '3150703', ['NIDHI'], 'R004', '004', {
  branch: 'CSE & CSD',
  branches: ['CSE', 'CSD'],
  subjectNameOverride: 'General Aptitude Module (PSC)',
});
addCse('VII Sem', 'Sec A & B', 'Wednesday', '17:00', '18:00', 'DE-2', [], null, 'Institutional Slot');

// Friday
addCse('VII Sem', 'CSE A & B', 'Friday', '14:00', '17:00', '3150702', ['PKJ', 'YR'], 'R113B', 'J116 (113B)', {
  subjectNameOverride: 'Discipline Specific Tools & Creative Problem Solving Lab',
});
addCse('VII Sem', 'CSD', 'Friday', '14:00', '17:00', '3290702', ['LA'], 'R119', 'J119', {
  deptId: DEPT.CSD,
  branch: 'CSD',
  branches: ['CSD'],
  subject: CSD_SUBJ['3290702'],
  subjectNameOverride: 'Discipline Specific Tools & Creative Problem Solving Lab',
});
addCse('VII Sem', 'Sec B', 'Friday', '17:00', '18:00', '1000008', ['PKJ'], 'R113B', 'J116 (113B)');

const mergedTimetable = [...preservedEntries, ...newEntries];

await Promise.all([
  db.write('teachers.json', teachersData),
  db.write('users.json', usersData),
  db.write('classrooms.json', roomsData),
  db.write('subjects.json', subjectsData),
  db.write('timetable.json', mergedTimetable),
]);

console.log(`Imported IT entries: ${newEntries.filter((e) => e.branch === 'IT').length}`);
console.log(`Imported CSE/CSD entries: ${newEntries.filter((e) => e.branch !== 'IT').length}`);
console.log(`Total timetable entries: ${mergedTimetable.length} (preserved ${preservedEntries.length} AI entries)`);
console.log(`Total teachers: ${teachersData.length}, rooms: ${roomsData.length}, subjects: ${subjectsData.length}`);
