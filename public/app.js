const $ = selector => document.querySelector(selector);
const auth = $('#auth');
const workspace = $('#workspace');
const authForm = $('#auth-form');
const editor = $('#editor');
const editForm = $('#edit-form');
const states = { todo: 'Todo', doing: 'Doing', done: 'Done' };
const priorities = { low: '低优先级', medium: '中优先级', high: '高优先级' };
let projects = [];
let active = null;
let tasks = [];
let registration = false;
let editing;
let dragged;
let selectionVersion = 0;

document.querySelectorAll('.brand-slot').forEach(slot => slot.append($('#brand').content.cloneNode(true)));
editor.setAttribute('aria-labelledby', 'editor-title');

async function api(path, method = 'GET', data) {
  const response = await fetch('/api' + path, {
    method,
    ...(data === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  });
  if (response.status === 204) return;
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error), { status: response.status });
  return payload;
}

function showError(node, error) {
  node.textContent = error?.message ?? '';
  node.hidden = !error;
}

function action(node, callback) {
  return async event => {
    try {
      showError(node);
      await callback(event);
    } catch (error) {
      if (error.status === 401 && !workspace.hidden) {
        showAuth();
        showError(authForm.querySelector('.error'), new Error('请重新登录'));
      } else {
        showError(node, error);
      }
    }
  };
}

function showAuth() {
  selectionVersion++;
  active = null;
  tasks = [];
  projects = [];
  if (editor.open) editor.close();
  workspace.hidden = true;
  auth.hidden = false;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const notice = $('#notice');
const projectPath = id => '/projects/' + id;

function renderProjects() {
  $('#projects').replaceChildren(...projects.map(project => {
    const button = element('button', project.name, 'project-link');
    if (active?.id === project.id) button.setAttribute('aria-current', 'true');
    button.onclick = action(notice, () => selectProject(project));
    return button;
  }));
}

async function selectProject(project) {
  const version = ++selectionVersion;
  const result = project ? await api(projectPath(project.id) + '/tasks') : [];
  if (version !== selectionVersion) return;
  active = project;
  tasks = result;
  renderProjects();
  renderBoard();
}

async function loadProjects(preferred = active?.id) {
  projects = await api('/projects');
  await selectProject(projects.find(project => project.id === preferred) ?? projects[0]);
}

function renderBoard() {
  $('#project').hidden = !active;
  $('#empty').hidden = !!active;
  if (!active) return;
  const projectId = active.id;
  $('#project-name').textContent = active.name;
  $('#project-description').textContent = active.description;
  $('#project-description').hidden = !active.description;
  $('#total').textContent = tasks.length;
  $('#in-progress').textContent = tasks.filter(task => task.status === 'doing').length;
  const done = tasks.filter(task => task.status === 'done').length;
  $('#progress').textContent = (tasks.length ? Math.round(done / tasks.length * 100) : 0) + '%';

  $('#board').replaceChildren(...Object.entries(states).map(([status, title]) => {
    const group = tasks.filter(task => task.status === status);
    const column = element('section', undefined, 'column ' + status);
    const header = element('header');
    const add = element('button', '＋', 'icon');
    add.setAttribute('aria-label', '在 ' + title + ' 新建任务');
    add.onclick = () => openEditor('task', { status, priority: 'medium' });
    header.append(element('h2', title), element('span', group.length, 'count'), add);
    column.append(header);
    column.ondragover = event => {
      if (dragged?.projectId !== projectId) return;
      event.preventDefault();
      column.classList.add('drop');
    };
    column.ondragleave = event => {
      if (!column.contains(event.relatedTarget)) column.classList.remove('drop');
    };
    column.ondrop = action(notice, async event => {
      event.preventDefault();
      column.classList.remove('drop');
      const item = dragged;
      dragged = null;
      if (item?.projectId !== projectId || item.status === status) return;
      const updated = await api(projectPath(projectId) + '/tasks/' + item.id, 'PATCH', { status });
      if (active?.id === projectId) {
        tasks = tasks.map(task => task.id === updated.id ? updated : task);
        renderBoard();
      }
    });
    if (!group.length) column.append(element('p', '暂无任务', 'column-empty'));
    for (const task of group) {
      const card = element('button', undefined, 'card');
      card.type = 'button';
      card.draggable = true;
      card.onclick = () => openEditor('task', task);
      card.ondragstart = event => {
        dragged = { id: task.id, status, projectId };
        event.dataTransfer.setData('text/plain', String(task.id));
        event.dataTransfer.effectAllowed = 'move';
      };
      card.ondragend = () => {
        dragged = null;
        document.querySelectorAll('.drop').forEach(node => node.classList.remove('drop'));
      };
      card.append(element('strong', task.title));
      if (task.notes) card.append(element('span', task.notes, 'notes'));
      const meta = element('span', undefined, 'meta');
      meta.append(element('span', priorities[task.priority], 'priority ' + task.priority));
      if (task.dueDate) {
        const due = element('time', task.dueDate);
        due.dateTime = task.dueDate;
        meta.append(due);
      }
      card.append(meta);
      column.append(card);
    }
    return column;
  }));
}

function openEditor(type, item = {}) {
  editing = { type, item, projectId: active?.id };
  $('#editor-fields').replaceChildren($(`#${type}-fields`).content.cloneNode(true));
  for (const control of $('#editor-fields').querySelectorAll('[name]')) {
    control.value = item[control.name] ?? '';
  }
  $('#editor-title').textContent = (item.id ? '编辑' : '新建') + (type === 'project' ? '项目' : '任务');
  $('#delete-item').hidden = !item.id;
  showError(editForm.querySelector('.error'));
  editor.showModal();
}

function editAction(callback) {
  return action(editForm.querySelector('.error'), async event => {
    event.preventDefault();
    const buttons = [...editForm.querySelectorAll('button')];
    if (buttons.some(button => button.disabled)) return;
    buttons.forEach(button => { button.disabled = true; });
    try {
      await callback(editing);
    } finally {
      buttons.forEach(button => { button.disabled = false; });
    }
  });
}

editForm.onsubmit = editAction(async ({ type, item, projectId }) => {
  const data = Object.fromEntries(new FormData(editForm));
  if (type === 'project') {
    const saved = await api(item.id ? projectPath(item.id) : '/projects', item.id ? 'PUT' : 'POST', data);
    await loadProjects(saved.id);
  } else {
    const path = projectPath(projectId) + '/tasks';
    const saved = await api(item.id ? path + '/' + item.id : path, item.id ? 'PUT' : 'POST', data);
    if (active?.id === projectId) {
      tasks = item.id ? tasks.map(task => task.id === saved.id ? saved : task) : [...tasks, saved];
      renderBoard();
    }
  }
  editor.close();
});

$('#delete-item').onclick = editAction(async ({ type, item, projectId }) => {
  const isProject = type === 'project';
  if (!window.confirm(isProject ? '删除此项目及其所有任务？' : '删除此任务？')) return;
  await api(isProject ? projectPath(item.id) : projectPath(projectId) + '/tasks/' + item.id, 'DELETE');
  if (isProject) {
    await loadProjects();
  } else if (active?.id === projectId) {
    tasks = tasks.filter(task => task.id !== item.id);
    renderBoard();
  }
  editor.close();
});

$('#close-editor').onclick = () => editor.close();
editor.oncancel = event => {
  if (editForm.querySelector('button:disabled')) event.preventDefault();
};
$('#new-project').onclick = $('#first-project').onclick = () => openEditor('project');
$('#edit-project').onclick = () => openEditor('project', active);
$('#add-task').onclick = () => openEditor('task', { status: 'todo', priority: 'medium' });

async function showWorkspace(user) {
  await loadProjects();
  $('#account-email').textContent = user.email;
  showError(notice);
  auth.hidden = true;
  workspace.hidden = false;
}

$('#auth-toggle').onclick = () => {
  registration = !registration;
  const title = registration ? '创建账号' : '登录';
  $('#auth-title').textContent = title;
  authForm.querySelector('button').textContent = title;
  authForm.elements.password.autocomplete = registration ? 'new-password' : 'current-password';
  $('#auth-toggle').textContent = registration ? '已有账号？去登录' : '创建账号';
  showError(authForm.querySelector('.error'));
};
authForm.onsubmit = action(authForm.querySelector('.error'), async event => {
  event.preventDefault();
  const submit = authForm.querySelector('button');
  if (submit.disabled) return;
  submit.disabled = $('#auth-toggle').disabled = true;
  try {
    const user = await api(registration ? '/register' : '/login', 'POST', Object.fromEntries(new FormData(authForm)));
    await showWorkspace(user);
    authForm.reset();
  } finally {
    submit.disabled = $('#auth-toggle').disabled = false;
  }
  if (registration) $('#auth-toggle').click();
});
$('#logout').onclick = action(notice, async () => {
  await api('/logout', 'POST', {});
  showAuth();
});

try {
  await showWorkspace(await api('/me'));
} catch (error) {
  showAuth();
  if (error.status !== 401) showError(authForm.querySelector('.error'), error);
}
