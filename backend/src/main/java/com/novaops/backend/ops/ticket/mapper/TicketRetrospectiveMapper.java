package com.novaops.backend.ops.ticket.mapper;

import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

public interface TicketRetrospectiveMapper {

  record Candidate(String ticketId, String documentId, String title, String summary, String resolution) {}

  @Select("""
      <script>
      select ticket_id, document_id, title, summary, resolution
      from (
        select r.ticket_id, r.document_id, t.title, r.summary, r.resolution, r.updated_at,
          <foreach collection="terms" item="term" separator="+">
            case when locate(#{term}, lower(t.title)) &gt; 0 then 1 else 0 end
          </foreach> as score
        from biz_ticket_retrospective r
        join biz_ticket t on t.id = r.ticket_id and t.status = 'done'
        join kb_document d on d.id = r.document_id and d.deleted = 0 and d.status = 'READY'
        where r.ticket_id &lt;&gt; #{ticketId} and r.reviewed_by is not null and trim(r.reviewed_by) &lt;&gt; ''
      ) candidates
      where score &gt; 0
      order by score desc, updated_at desc, ticket_id asc
      limit 3
      </script>
      """)
  List<Candidate> similar(@Param("ticketId") String ticketId, @Param("terms") List<String> terms);

  record Row(String ticketId, int version, String summary, String resolution, String followUp,
             String sourceJson, String documentId, LocalDateTime updatedAt) {}

  @Select("""
      select ticket_id, version, summary, resolution, follow_up, source_json, document_id, updated_at
      from biz_ticket_retrospective where ticket_id = #{ticketId}
      """)
  Row find(@Param("ticketId") String ticketId);

  @Insert("""
      insert into biz_ticket_retrospective
        (ticket_id, version, summary, resolution, follow_up, source_json, edited_by, updated_at)
      values (#{row.ticketId}, 1, #{row.summary}, #{row.resolution}, #{row.followUp},
              #{row.sourceJson}, #{actor}, current_timestamp(3))
      """)
  int insert(@Param("row") Row row, @Param("actor") String actor);

  @Update("""
      update biz_ticket_retrospective
      set version = version + 1, summary = #{row.summary}, resolution = #{row.resolution},
          follow_up = #{row.followUp}, source_json = #{row.sourceJson},
          edited_by = #{actor}, updated_at = current_timestamp(3)
      where ticket_id = #{row.ticketId} and version = #{row.version} and document_id is null
      """)
  int edit(@Param("row") Row row, @Param("actor") String actor);

  @Update("""
      update biz_ticket_retrospective
      set version = version + 1, document_id = #{documentId}, reviewed_by = #{actor}, updated_at = current_timestamp(3)
      where ticket_id = #{ticketId} and version = #{version} and document_id is null
      """)
  int publish(@Param("ticketId") String ticketId, @Param("version") int version,
              @Param("documentId") String documentId, @Param("actor") String actor);
}
