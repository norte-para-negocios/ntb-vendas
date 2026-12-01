// Reserva o trabalho para ESTE agente (01/12/2026). Antes o agente marcava "printing" sem condição e imprimia sempre:
// com o app do Windows (ou um tablet) aberto na mesma loja, os dois pegavam o mesmo trabalho e o papel saía 2x.
// Agora é o mesmo UPDATE ... WHERE status = 'pending' do motor do Windows: só quem mudou a linha imprime.
async function reservarJob(supabase, jobId) {
  const { data, error } = await supabase.from('print_jobs').update({ status: 'printing' }).eq('id', jobId).eq('status', 'pending').select('id');
  if (error) throw new Error(error.message);
  return Array.isArray(data) && data.length === 1;
}

module.exports = { reservarJob };
