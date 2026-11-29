package ru.homebudget.finkeeper.data.local.dao

import ru.homebudget.finkeeper.data.local.database.FinKeeperDatabase
import ru.homebudget.finkeeper.data.local.database.Savings_transactions

/**
 * DAO для работы с транзакциями накоплений
 */
class SavingsTransactionDao(private val database: FinKeeperDatabase) {
    
    private val queries = database.finKeeperDatabaseQueries
    
    /**
     * Получение транзакции по ID
     */
    fun getById(id: Long): SavingsTransaction? = 
        queries.getSavingsTransactionById(id).executeAsOneOrNull()?.let { toSavingsTransaction(it) }
    
    /**
     * Получение всех транзакций для цели
     */
    fun getByGoal(goalId: Long): List<SavingsTransaction> = 
        queries.getSavingsTransactionsByGoal(goalId).executeAsList().map { toSavingsTransaction(it) }
    
    /**
     * Получение всех транзакций пользователя
     */
    fun getAllByUser(userId: Long): List<SavingsTransaction> = 
        queries.getAllSavingsTransactionsByUser(userId).executeAsList().map { toSavingsTransaction(it) }
    
    /**
     * Создание новой транзакции
     */
    fun insert(
        userId: Long,
        savingsGoalId: Long,
        monthId: Long? = null,
        amount: Long,
        type: String,
        description: String? = null,
        date: String,
        createdAt: String? = null,
        updatedAt: String? = null,
        serverId: String? = null,
        syncStatus: String = "synced",
        authorUserId: Long? = null,
        authorName: String? = null,
        visibility: String = "family",
    ): Long {
        val now = getCurrentDateTime()
        return database.transactionWithResult {
            queries.insertSavingsTransaction(
                user_id = userId,
                savings_goal_id = savingsGoalId,
                month_id = monthId,
                amount = amount,
                type = type,
                description = description,
                date = date,
                author_user_id = authorUserId,
                author_name = authorName,
                visibility = visibility,
                created_at = createdAt ?: now,
                updated_at = updatedAt ?: createdAt ?: now,
                server_id = serverId,
                sync_status = syncStatus
            )
            queries.lastInsertRowId().executeAsOne()
        }
    }
    
    /**
     * Обновление транзакции
     */
    fun update(
        id: Long,
        savingsGoalId: Long,
        monthId: Long? = null,
        amount: Long,
        type: String,
        description: String? = null,
        date: String,
        updatedAt: String? = null,
        serverId: String? = null,
        syncStatus: String = "synced",
        authorUserId: Long? = null,
        authorName: String? = null,
        visibility: String = "family",
    ) {
        val now = getCurrentDateTime()
        queries.updateSavingsTransactionById(
            savings_goal_id = savingsGoalId,
            month_id = monthId,
            amount = amount,
            type = type,
            description = description,
            date = date,
            author_user_id = authorUserId,
            author_name = authorName,
            visibility = visibility,
            updated_at = updatedAt ?: now,
            server_id = serverId,
            sync_status = syncStatus,
            id = id
        )
    }
    
    /**
     * Обновление статуса синхронизации
     */
    fun updateSyncStatus(id: Long, syncStatus: String, serverId: String? = null) {
        queries.updateSavingsTransactionSyncStatus(
            sync_status = syncStatus,
            server_id = serverId,
            id = id
        )
    }

    /**
     * Проставляет месяц транзакции, только если он ещё не задан. updated_at не трогает:
     * это локальное дозаполнение, а не изменение данных
     */
    fun fillMonthIdIfMissing(id: Long, monthId: Long) {
        queries.fillSavingsTransactionMonthId(month_id = monthId, id = id)
    }

    /**
     * Удаление транзакции по ID
     */
    fun deleteById(id: Long) {
        queries.deleteSavingsTransactionById(id)
    }
    
    /**
     * Удаление всех транзакций пользователя
     */
    fun deleteAllByUser(userId: Long) {
        queries.deleteAllSavingsTransactionsByUser(userId)
    }
    
    /**
     * Удаление всех транзакций для цели
     */
    fun deleteAllByGoal(goalId: Long) {
        queries.deleteAllSavingsTransactionsByGoal(goalId)
    }
    
    /**
     * Получение транзакции по server_id
     */
    fun getByServerId(serverId: String): SavingsTransaction? = 
        queries.getSavingsTransactionByServerId(serverId).executeAsOneOrNull()?.let { toSavingsTransaction(it) }
    
    /**
     * Получение транзакций ожидающих синхронизации
     */
    fun getPendingSync(): List<SavingsTransaction> = 
        queries.getSavingsTransactionsPendingSync().executeAsList().map { toSavingsTransaction(it) }
    
    /**
     * Проверка существования по ID
     */
    fun existsById(id: Long): Boolean {
        return queries.savingsTransactionExistsById(id).executeAsOne()
    }

    /**
     * Проверка существования по server ID
     */
    fun existsByServerId(serverId: String): Boolean {
        return queries.savingsTransactionExistsByServerId(serverId).executeAsOne()
    }
    
    /**
     * Удаление всех транзакций
     */
    fun deleteAll() {
        queries.deleteAllSavingsTransactions()
    }
    
    private fun toSavingsTransaction(entity: Savings_transactions): SavingsTransaction {
        return SavingsTransaction(
            id = entity.id,
            userId = entity.user_id,
            savingsGoalId = entity.savings_goal_id,
            monthId = entity.month_id,
            amount = entity.amount,
            type = entity.type,
            description = entity.description,
            date = entity.date,
            createdAt = entity.created_at,
            updatedAt = entity.updated_at,
            serverId = entity.server_id,
            syncStatus = entity.sync_status,
            authorUserId = entity.author_user_id,
            authorName = entity.author_name,
            visibility = entity.visibility,
        )
    }
    
    private fun getCurrentDateTime(): String {
        val now = kotlin.time.Clock.System.now()
        return now.toString()
    }
}

/**
 * Модель транзакции накопления
 */
data class SavingsTransaction(
    val id: Long,
    val userId: Long,
    val savingsGoalId: Long,
    val monthId: Long?,
    val amount: Long,
    val type: String,
    val description: String?,
    val date: String,
    val createdAt: String,
    val updatedAt: String,
    val serverId: String?,
    val syncStatus: String,
    val authorUserId: Long? = null,
    val authorName: String? = null,
    val visibility: String = "family",
)
